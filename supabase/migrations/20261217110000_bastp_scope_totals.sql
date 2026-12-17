-- ============================================================================
-- BASTP scope totals: bill one work scope of a BASTP as a single quantity
-- (for example "Steelwork 204,780 Kg") instead of pricing each work detail.
--
-- Target schema: daily_report_shipyard.
--
-- Used for New Building BASTPs, where whole scopes are billed by weight. PPIC
-- ticks a scope while making the BASTP and types the quantity and unit;
-- Finance later enters the unit price on the invoice, exactly like a general
-- service. The work details of the scope stay listed on the BASTP at their own
-- quantity and carry no price.
--
-- The "New Building only" rule is enforced by the screens, not here, so the
-- table stays open if another work type ever needs it.
-- ============================================================================

set search_path to daily_report_shipyard;

create table bastp_scope_totals (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  bastp_id bigint not null references bastp(id),
  work_scope_id bigint not null references work_scope(id),
  -- What the scope is billed by, typed while making the BASTP.
  quantity numeric not null check (quantity > 0),
  uom text not null check (btrim(uom) <> ''),
  remarks text,
  -- Filled by Finance on the invoice, like general_services.
  unit_price numeric not null default 0,
  payment_price numeric not null default 0,
  user_id bigint references profiles(id)
);

-- One total per scope per BASTP.
create unique index bastp_scope_totals_uq
  on bastp_scope_totals (bastp_id, work_scope_id) where deleted_at is null;
create index bastp_scope_totals_bastp_idx
  on bastp_scope_totals (bastp_id) where deleted_at is null;

alter table bastp_scope_totals enable row level security;

grant select, insert, update, delete on bastp_scope_totals to authenticated;

create policy "Enable read access for all users" on bastp_scope_totals
  for select using (true);
create policy "Enable insert for authenticated users only" on bastp_scope_totals
  for insert to authenticated with check (true);
create policy "Enable update for authenticated users only" on bastp_scope_totals
  for update to authenticated using (true) with check (true);
-- Editing a BASTP replaces its scope totals (delete, then insert), so a delete
-- policy is needed from the start (see 20260731110000 for the same bug on
-- general_services).
create policy "Enable delete for authenticated users only" on bastp_scope_totals
  for delete to authenticated using (true);

-- The read-only report API role needs its own read policy on RLS tables.
do $$
declare
  v_role text := 'data_api_ro_daily_report_shipyard';
begin
  if exists (select 1 from pg_roles where rolname = v_role) then
    execute format('grant select on daily_report_shipyard.bastp_scope_totals to %I', v_role);
    if not exists (
      select 1 from pg_policies
      where schemaname = 'daily_report_shipyard'
        and tablename = 'bastp_scope_totals'
        and policyname = 'data_api_ro read'
    ) then
      execute format(
        'create policy "data_api_ro read" on daily_report_shipyard.bastp_scope_totals for select to %I using (true)',
        v_role
      );
    end if;
  end if;
end $$;

comment on table bastp_scope_totals is
  'One optional billed total per work scope of a BASTP (quantity, unit, Finance price). New Building BASTPs use it to bill a whole scope, e.g. Steelwork in Kg.';
