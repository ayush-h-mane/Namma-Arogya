-- The API validates the phone before encryption. The stored envelope includes
-- the version, nonce and authentication tag in addition to the phone itself.
alter table public.patients alter column emergency_contact_phone type text;
