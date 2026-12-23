-- ============================================================================
-- Invoice BASTPs: let one invoice cover several BASTPs of the same vessel.
--
-- Target schema: daily_report_shipyard.
--
-- Until now an invoice pointed at exactly one BASTP (invoice_details.bastp_id).
-- Finance sometimes bills several BASTPs of one vessel on a single invoice.
-- This table lists every BASTP an invoice covers. invoice_details.bastp_id is
-- kept as the invoice's first BASTP, so older screens and exports keep
-- working; this table is the full list.
--
-- A BASTP can be on one live invoice at a time. The screens delete the link
-- rows when an invoice is deleted, which frees its BASTPs again.
-- ============================================================================

set search_path to daily_report_shipyard;

create table invoice_bastps (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  invoice_id bigint not null references invoice_details(id) on delete cascade,
  bastp_id bigint not null references bastp(id)
);

-- One live invoice per BASTP, and a BASTP is listed once per invoice.
create unique index invoice_bastps_bastp_uq on invoice_bastps (bastp_id);
create unique index invoice_bastps_invoice_bastp_uq
  on invoice_bastps (invoice_id, bastp_id);
create index invoice_bastps_invoice_idx on invoice_bastps (invoice_id);

alter table invoice_bastps enable row level security;

grant select, insert, update, delete on invoice_bastps to authenticated;

create policy "Enable read access for all users" on invoice_bastps
  for select using (true);
create policy "Enable insert for authenticated users only" on invoice_bastps
  for insert to authenticated with check (true);
create policy "Enable update for authenticated users only" on invoice_bastps
  for update to authenticated using (true) with check (true);
-- Editing an invoice adds and removes BASTPs, and deleting an invoice frees
-- them, so a delete policy is needed from the start.
create policy "Enable delete for authenticated users only" on invoice_bastps
  for delete to authenticated using (true);

-- Every live invoice already covers its own BASTP.
insert into invoice_bastps (invoice_id, bastp_id, created_at)
select i.id, i.bastp_id, coalesce(i.created_at, now())
from invoice_details i
join bastp b on b.id = i.bastp_id and b.deleted_at is null
where i.deleted_at is null
  and i.bastp_id is not null
on conflict do nothing;

-- The read-only report API role needs its own read policy on RLS tables.
do $$
declare
  v_role text := 'data_api_ro_daily_report_shipyard';
begin
  if exists (select 1 from pg_roles where rolname = v_role) then
    execute format('grant select on daily_report_shipyard.invoice_bastps to %I', v_role);
    if not exists (
      select 1 from pg_policies
      where schemaname = 'daily_report_shipyard'
        and tablename = 'invoice_bastps'
        and policyname = 'data_api_ro read'
    ) then
      execute format(
        'create policy "data_api_ro read" on daily_report_shipyard.invoice_bastps for select to %I using (true)',
        v_role
      );
    end if;
  end if;
end $$;

comment on table invoice_bastps is
  'Every BASTP an invoice covers. invoice_details.bastp_id stays as the invoice''s first BASTP; a BASTP is on one live invoice at a time.';

notify pgrst, 'reload schema';
