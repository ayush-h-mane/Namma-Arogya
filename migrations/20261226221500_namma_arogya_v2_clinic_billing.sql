-- Namma Arogya V2 (Track C Module 6): Clinic Billing & Printable GST-Ready Receipts
-- Additive PostgreSQL 17 migration on top of Slices 1–6 + V2 Booking + Modules 1–5

create or replace function private.fn_namma_arogya_lock_clinic_bill()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Clinic bills cannot be deleted; use audited voiding instead'
      using errcode = '55000';
  end if;

  if new.id is distinct from old.id
     or new.bill_number is distinct from old.bill_number
     or new.clinic_id is distinct from old.clinic_id
     or new.patient_id is distinct from old.patient_id
     or new.created_by_user_id is distinct from old.created_by_user_id
     or new.created_by_role is distinct from old.created_by_role
     or new.currency_code is distinct from old.currency_code
     or new.subtotal_paise is distinct from old.subtotal_paise
     or new.tax_paise is distinct from old.tax_paise
     or new.discount_paise is distinct from old.discount_paise
     or new.total_paise is distinct from old.total_paise then
    raise exception 'Immutable clinic bill core totals and identity fields cannot be modified'
      using errcode = '55000';
  end if;

  if old.payment_status = 'void' then
    raise exception 'Voided clinic bill is permanently immutable' using errcode = '55000';
  end if;

  if old.payment_status = 'paid' then
    if new.payment_status = 'void'
       and new.void_reason is not null
       and length(trim(new.void_reason)) >= 5
       and new.payment_method is not distinct from old.payment_method
       and new.payment_reference is not distinct from old.payment_reference
       and new.paid_at is not distinct from old.paid_at then
      return new;
    end if;
    raise exception 'Paid clinic bill can only be voided with a valid void_reason'
      using errcode = '55000';
  end if;

  if old.payment_status = 'unpaid' then
    if new.payment_status = 'paid' and new.payment_method is not null then
      return new;
    end if;
    if new.payment_status = 'void'
       and new.void_reason is not null
       and length(trim(new.void_reason)) >= 5 then
      return new;
    end if;
    raise exception 'Invalid payment_status transition on clinic bill'
      using errcode = '55000';
  end if;

  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_clinic_bill() from public, anon, authenticated;

create table if not exists public.clinic_bills (
  id                 uuid primary key default gen_random_uuid(),
  bill_number        varchar(40) not null unique,
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  patient_id         uuid not null references public.patients(id) on delete restrict,
  appointment_id     uuid null references public.appointments(id) on delete set null,
  created_by_user_id text not null references auth."user"(id) on delete restrict,
  created_by_role    varchar(24) not null check (created_by_role in ('receptionist', 'clinic_owner')),
  currency_code      varchar(8) not null default 'INR',
  subtotal_paise     integer not null check (subtotal_paise >= 0),
  tax_paise          integer not null default 0 check (tax_paise >= 0),
  discount_paise     integer not null default 0 check (discount_paise >= 0),
  total_paise        integer not null check (total_paise >= 0),
  payment_status     varchar(20) not null default 'unpaid'
    check (payment_status in ('unpaid', 'paid', 'void')),
  payment_method     varchar(24) null
    check (payment_method is null or payment_method in ('cash', 'upi', 'card', 'bank_transfer', 'insurance')),
  payment_reference  varchar(80) not null default '',
  paid_at            timestamptz null,
  voided_at          timestamptz null,
  void_reason        varchar(240) null,
  notes              varchar(300) not null default '',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint fk_clinic_bills_creator_membership
    foreign key (clinic_id, created_by_user_id)
    references public.clinic_memberships (clinic_id, user_id)
    on delete restrict
);

create index if not exists ix_clinic_bills_clinic_created
  on public.clinic_bills (clinic_id, created_at desc);
create index if not exists ix_clinic_bills_patient_created
  on public.clinic_bills (patient_id, created_at desc);
create index if not exists ix_clinic_bills_appointment
  on public.clinic_bills (appointment_id)
  where appointment_id is not null;
create index if not exists ix_clinic_bills_created_by
  on public.clinic_bills (created_by_user_id);

alter table public.clinic_bills enable row level security;
revoke all on table public.clinic_bills from public, anon, authenticated;
grant select on table public.clinic_bills to authenticated;

create policy "clinic_bills_select_patient" on public.clinic_bills
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_clinic_bills_immutable
  before update or delete on public.clinic_bills
  for each row
  execute function private.fn_namma_arogya_lock_clinic_bill();

create table if not exists public.clinic_bill_items (
  id                  uuid primary key default gen_random_uuid(),
  bill_id             uuid not null references public.clinic_bills(id) on delete restrict,
  description         varchar(160) not null,
  category            varchar(24) not null default 'consultation'
    check (category in ('consultation', 'procedure', 'lab', 'pharmacy', 'other')),
  quantity            integer not null default 1 check (quantity >= 1 and quantity <= 1000),
  unit_price_paise    integer not null check (unit_price_paise >= 0),
  gst_rate_bps        integer not null default 0 check (gst_rate_bps >= 0 and gst_rate_bps <= 2800),
  line_subtotal_paise integer not null check (line_subtotal_paise >= 0),
  line_tax_paise      integer not null check (line_tax_paise >= 0),
  line_total_paise    integer not null check (line_total_paise >= 0),
  sort_order          integer not null default 0
);

create index if not exists ix_clinic_bill_items_bill_order
  on public.clinic_bill_items (bill_id, sort_order asc);

alter table public.clinic_bill_items enable row level security;
revoke all on table public.clinic_bill_items from public, anon, authenticated;
grant select on table public.clinic_bill_items to authenticated;

create policy "clinic_bill_items_select_patient" on public.clinic_bill_items
  for select
  to authenticated
  using (
    bill_id in (
      select b.id
      from public.clinic_bills b
      join public.patients p on p.id = b.patient_id
      where p.user_id = (select auth.uid())
    )
  );

create trigger trg_clinic_bill_items_immutable
  before update or delete on public.clinic_bill_items
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();
