-- Preexisting sender-sharing teams are kept for the sign-in transition only.
alter table public.teams add column is_folder boolean not null default false;

alter table public.envelopes
  add column folder_id text references public.teams(id) on delete restrict;

create index envelopes_folder_created_idx
  on public.envelopes (folder_id, created_at desc, id desc);

-- Give folders their own namespace so an old team with the same name
-- cannot carry its membership into a newly created folder.
drop index public.teams_name_unique;
create unique index teams_name_unique
  on public.teams (is_folder, lower(name));

insert into public.teams (id, name, is_folder, created_at, updated_at)
select id, name, true, epoch, epoch
from (values
  ('client-contracts', 'Client Contracts'),
  ('team-contracts', 'Team Contracts'),
  ('creators-tra', 'Creators & TRA')
) as defaults(id, name)
cross join (select extract(epoch from now())::bigint as epoch) as timestamp;
