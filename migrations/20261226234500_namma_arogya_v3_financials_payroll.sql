-- Namma Arogya V3 (Module D — Phase 2 Financial Module): Pharmacy Bills (GST-Ready),
-- Staff Payroll Ledger, Hospital Expenses & Multi-Clinic P&L Integrity Triggers (PostgreSQL 17)

-- 1. Immutability lock triggers for pharmacy bills, payroll & expenses (`SET search_path = ''`)
create or replace function private.fn_namma_arogya_lock_pharmacy_bill()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'pharmacy_bills cannot be deleted' using errcode = '55000';
  end if;
  if old.status in ('paid', 'void') then
    raise exception 'Finalized pharmacy_bills (%) cannot be modified', old.status using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.patient_id is distinct from old.patient_id
     or new.invoice_number is distinct from old.invoice_number
     or new.subtotal_paise is distinct from old.subtotal_paise
     or new.gst_total_paise is distinct from old.gst_total_paise
     or new.total_paise is distinct from old.total_paise
     or new.created_by_user_id is distinct from old.created_by_user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'pharmacy_bills monetary totals and identity are immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

create or replace function private.fn_namma_arogya_lock_payroll()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'staff_payroll_records cannot be deleted' using errcode = '55000';
  end if;
  if old.status in ('paid', 'cancelled') then
    raise exception 'Finalized staff_payroll_records (%) cannot be modified', old.status using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.staff_user_id is distinct from old.staff_user_id
     or new.pay_period is distinct from old.pay_period
     or new.net_pay_paise is distinct from old.net_pay_paise then
    raise exception 'staff_payroll_records net pay and identity are immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

create or replace function private.fn_namma_arogya_lock_expense()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'clinic_expense_records cannot be deleted' using errcode = '55000';
  end if;
  if old.status in ('approved', 'rejected') then
    raise exception 'Reviewed clinic_expense_records (%) cannot be modified', old.status using errcode = '55000';
  end if;
  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.amount_paise is distinct from old.amount_paise
     or new.expense_date is distinct from old.expense_date then
    raise exception 'clinic_expense_records amount and identity are immutable' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function private.fn_namma_arogya_lock_pharmacy_bill() from public, anon, authenticated;
revoke all on function private.fn_namma_arogya_lock_payroll() from public, anon, authenticated;
revoke all on function private.fn_namma_arogya_lock_expense() from public, anon, authenticated;

-- 2. Pharmacy Bills (`public.pharmacy_bills`)
create table if not exists public.pharmacy_bills (
  id                 uuid primary key default gen_random_uuid(),
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  patient_id         uuid not null references public.patients(id) on delete restrict,
  prescription_id    uuid null references public.prescriptions(id) on delete restrict,
  invoice_number     varchar(48) not null unique,
  status             varchar(16) not null default 'unpaid'
    check (status in ('unpaid', 'paid', 'void')),
  subtotal_paise     integer not null check (subtotal_paise >= 0),
  gst_total_paise    integer not null check (gst_total_paise >= 0),
  total_paise        integer not null check (total_paise >= 0),
  payment_method     varchar(24) null
    check (payment_method is null or payment_method in ('cash', 'upi', 'card', 'bank_transfer', 'insurance')),
  payment_reference  varchar(120) null,
  paid_at            timestamptz null,
  void_reason        text null,
  created_by_user_id text not null references auth."user"(id) on delete restrict,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists ix_pharmacy_bills_clinic_created
  on public.pharmacy_bills (clinic_id, created_at desc);

create index if not exists ix_pharmacy_bills_patient_created
  on public.pharmacy_bills (patient_id, created_at desc);

alter table public.pharmacy_bills enable row level security;
revoke all on table public.pharmacy_bills from public, anon, authenticated;
grant select on table public.pharmacy_bills to authenticated;

create policy "pharmacy_bills_select_patient" on public.pharmacy_bills
  for select
  to authenticated
  using (
    patient_id in (
      select p.id from public.patients p where p.user_id = (select auth.uid())
    )
  );

create trigger trg_pharmacy_bills_lock
  before update or delete on public.pharmacy_bills
  for each row
  execute function private.fn_namma_arogya_lock_pharmacy_bill();

-- 3. Append-Only Pharmacy Bill Line Items (`public.pharmacy_bill_items`)
create table if not exists public.pharmacy_bill_items (
  id                 uuid primary key default gen_random_uuid(),
  bill_id            uuid not null references public.pharmacy_bills(id) on delete restrict,
  medicine_name      varchar(160) not null,
  batch_number       varchar(64) not null default '',
  quantity           integer not null check (quantity >= 1),
  unit_price_paise   integer not null check (unit_price_paise >= 0),
  gst_rate_bps       integer not null default 1200 check (gst_rate_bps between 0 and 2800),
  line_subtotal_paise integer not null check (line_subtotal_paise >= 0),
  line_gst_paise     integer not null check (line_gst_paise >= 0),
  line_total_paise   integer not null check (line_total_paise >= 0),
  sort_order         integer not null default 0
);

create index if not exists ix_pharmacy_bill_items_bill
  on public.pharmacy_bill_items (bill_id, sort_order);

alter table public.pharmacy_bill_items enable row level security;
revoke all on table public.pharmacy_bill_items from public, anon, authenticated;
grant select on table public.pharmacy_bill_items to authenticated;

create policy "pharmacy_bill_items_select_patient" on public.pharmacy_bill_items
  for select
  to authenticated
  using (
    bill_id in (
      select b.id
      from public.pharmacy_bills b
      join public.patients p on p.id = b.patient_id
      where p.user_id = (select auth.uid())
    )
  );

create trigger trg_pharmacy_bill_items_immutable
  before update or delete on public.pharmacy_bill_items
  for each row
  execute function private.fn_namma_arogya_block_immutable_mutation();

-- 4. Staff Payroll Ledger (`public.staff_payroll_records`) — zero PHI
create table if not exists public.staff_payroll_records (
  id                 uuid primary key default gen_random_uuid(),
  clinic_id          uuid not null references public.clinics(id) on delete restrict,
  staff_user_id      text not null references auth."user"(id) on delete restrict,
  role_code          varchar(32) not null,
  pay_period         varchar(7) not null check (pay_period ~ '^[0-9]{4}-[0-9]{2}$'),
  base_salary_paise  integer not null check (base_salary_paise >= 0),
  allowances_paise   integer not null default 0 check (allowances_paise >= 0),
  deductions_paise   integer not null default 0 check (deductions_paise >= 0),
  net_pay_paise      integer not null check (net_pay_paise >= 0),
  status             varchar(16) not null default 'pending'
    check (status in ('pending', 'paid', 'cancelled')),
  payment_reference  varchar(120) null,
  paid_at            timestamptz null,
  created_by_user_id text not null references auth."user"(id) on delete restrict,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint uq_staff_payroll_period unique (clinic_id, staff_user_id, pay_period)
);

create index if not exists ix_staff_payroll_clinic_period
  on public.staff_payroll_records (clinic_id, pay_period desc, status);

alter table public.staff_payroll_records enable row level security;
revoke all on table public.staff_payroll_records from public, anon, authenticated;

create trigger trg_staff_payroll_lock
  before update or delete on public.staff_payroll_records
  for each row
  execute function private.fn_namma_arogya_lock_payroll();

-- 5. Hospital / Clinic Operational Expense Ledger (`public.clinic_expense_records`) — zero PHI
create table if not exists public.clinic_expense_records (
  id                  uuid primary key default gen_random_uuid(),
  clinic_id           uuid not null references public.clinics(id) on delete restrict,
  category            varchar(32) not null
    check (category in ('supplies', 'utilities', 'equipment', 'rent', 'maintenance', 'other')),
  vendor_name         varchar(160) not null,
  description         text not null,
  amount_paise        integer not null check (amount_paise > 0),
  expense_date        date not null,
  receipt_reference   varchar(120) not null default '',
  status              varchar(16) not null default 'recorded'
    check (status in ('recorded', 'approved', 'rejected')),
  recorded_by_user_id text not null references auth."user"(id) on delete restrict,
  approved_by_user_id text null references auth."user"(id) on delete restrict,
  approved_at         timestamptz null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists ix_clinic_expense_records_clinic_date
  on public.clinic_expense_records (clinic_id, expense_date desc, status);

alter table public.clinic_expense_records enable row level security;
revoke all on table public.clinic_expense_records from public, anon, authenticated;

create trigger trg_clinic_expense_lock
  before update or delete on public.clinic_expense_records
  for each row
  execute function private.fn_namma_arogya_lock_expense();
