-- Only accounts provisioned when an administrator grants folder access can
-- complete account verification through their first the staff portal sign-in.
alter table public."user"
  add column signer_portal_pending boolean not null default false;
