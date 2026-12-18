-- ============================================================================
-- BASTP work orders: remember which work order a BASTP with no work details
-- was made for.
--
-- Target schema: daily_report_shipyard.
--
-- A BASTP normally learns its work orders from its work details. A BASTP made
-- from general services alone has no work details, so it could not point at a
-- work order at all: the WO number was missing from its list, details, print
-- and invoice. This table holds that link.
--
-- Only BASTPs without work details write rows here; the screens derive the
-- work orders of every other BASTP from its work details as before, so a BASTP
-- never lists the same work order twice.
-- ============================================================================

set search_path to daily_report_shipyard;

create table bastp_work_orders (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  bastp_id bigint not null references bastp(id),
  work_order_id bigint not null references work_order(id),
  user_id bigint references profiles(id)
);

-- A work order is linked to a BASTP at most once.
create unique index bastp_work_orders_uq
  on bastp_work_orders (bastp_id, work_order_id) where deleted_at is null;
create index bastp_work_orders_bastp_idx
  on bastp_work_orders (bastp_id) where deleted_at is null;
-- "Which BASTPs were made for this work order" is asked from the work order side.
create index bastp_work_orders_wo_idx
  on bastp_work_orders (work_order_id) where deleted_at is null;

alter table bastp_work_orders enable row level security;

grant select, insert, update, delete on bastp_work_orders to authenticated;

create policy "Enable read access for all users" on bastp_work_orders
  for select using (true);
create policy "Enable insert for authenticated users only" on bastp_work_orders
  for insert to authenticated with check (true);
create policy "Enable update for authenticated users only" on bastp_work_orders
  for update to authenticated using (true) with check (true);
-- Editing a BASTP replaces its links (delete, then insert), so a delete policy
-- is needed from the start (see 20260731110000 for the same bug on
-- general_services).
create policy "Enable delete for authenticated users only" on bastp_work_orders
  for delete to authenticated using (true);

-- The read-only report API role needs its own read policy on RLS tables.
do $$
declare
  v_role text := 'data_api_ro_daily_report_shipyard';
begin
  if exists (select 1 from pg_roles where rolname = v_role) then
    execute format('grant select on daily_report_shipyard.bastp_work_orders to %I', v_role);
    if not exists (
      select 1 from pg_policies
      where schemaname = 'daily_report_shipyard'
        and tablename = 'bastp_work_orders'
        and policyname = 'data_api_ro read'
    ) then
      execute format(
        'create policy "data_api_ro read" on daily_report_shipyard.bastp_work_orders for select to %I using (true)',
        v_role
      );
    end if;
  end if;
end $$;

comment on table bastp_work_orders is
  'Work order(s) a BASTP with no work details was made for. BASTPs with work details get their work orders from those work details and have no rows here.';
