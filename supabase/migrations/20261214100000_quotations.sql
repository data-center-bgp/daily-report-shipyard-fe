-- ============================================================================
-- Quotation (Form Penawaran): PPIC's estimated price for each work detail of
-- a work order, kept as a comparison for Finance when it sets the real price.
--
-- Target schema: daily_report_shipyard.
--
-- One quotation per work order, one line per work detail. A quotation moves
-- DRAFT -> ISSUED (locked). Changing an issued quotation creates the next
-- revision: the old one becomes SUPERSEDED and a new DRAFT is copied from it,
-- leaving out work details cancelled in the meantime.
--
-- A quotation is never required by BASTP or invoicing. Materials, general
-- services and the Finance comparison are separate, later additions.
--
-- Unlike most of this app, the status is enforced in the database: it only
-- changes through issue_quotation() and revise_quotation(), and lines can only
-- be edited while the quotation is a draft.
-- ============================================================================

set search_path to daily_report_shipyard;

-- ── Tables ──────────────────────────────────────────────────────────────────
create table quotations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  work_order_id bigint not null references work_order(id),
  -- 0 for the first quotation of a work order, then 1, 2, ... per revision.
  revision_no int not null default 0,
  status text not null default 'DRAFT'
    check (status in ('DRAFT', 'ISSUED', 'SUPERSEDED')),
  -- Typed by hand for now.
  quotation_number text,
  quotation_date date,
  place text default 'Samarinda',
  -- Header block of the printed document, typed per quotation.
  dock_time text,
  type_of_work text,
  vessel_class text,
  year_built text,
  length_overall text,
  breadth_moulded text,
  depth_moulded text,
  owner_name text,
  owner_address text,
  attn text,
  mobile text,
  phone text,
  email text,
  cc text,
  -- Notes / terms printed under the price table.
  terms text,
  issued_at timestamptz,
  issued_by bigint references profiles(id),
  user_id bigint not null references profiles(id),
  updated_by bigint references profiles(id)
);

create unique index quotations_wo_revision_uq
  on quotations (work_order_id, revision_no) where deleted_at is null;
create index quotations_status_idx on quotations (status) where deleted_at is null;
-- A number is used once, ignoring case and stray spaces. A superseded revision
-- gives its number back so the next revision can keep it.
create unique index quotations_number_uq
  on quotations (lower(btrim(quotation_number)))
  where deleted_at is null and status <> 'SUPERSEDED' and btrim(coalesce(quotation_number, '')) <> '';

create table quotation_lines (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  deleted_at timestamptz,
  quotation_id bigint not null references quotations(id),
  work_details_id bigint not null references work_details(id),
  -- What was quoted, kept as written so an issued quotation never shifts when
  -- the work detail is edited later.
  description text not null,
  quantity numeric,
  uom text,
  -- Null while the price is still to be informed (shown as TBI when printed).
  unit_price numeric check (unit_price is null or unit_price >= 0),
  total_price numeric generated always as (coalesce(quantity, 0) * coalesce(unit_price, 0)) stored,
  remarks text,
  sort_order int not null default 0,
  updated_by bigint references profiles(id)
);

create unique index quotation_lines_unique_wd
  on quotation_lines (quotation_id, work_details_id) where deleted_at is null;
create index quotation_lines_quotation_idx
  on quotation_lines (quotation_id) where deleted_at is null;
create index quotation_lines_work_detail_idx
  on quotation_lines (work_details_id) where deleted_at is null;

-- ── Bookkeeping ─────────────────────────────────────────────────────────────
create or replace function quotation_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger quotations_touch_trg
  before update on quotations
  for each row execute function quotation_touch();
create trigger quotation_lines_touch_trg
  before update on quotation_lines
  for each row execute function quotation_touch();

-- Status and ownership columns only move through the two functions below.
create or replace function quotations_guard()
returns trigger
language plpgsql
as $$
begin
  -- Direct SQL (migrations, maintenance) has no signed-in user and is left alone.
  if auth.uid() is null or current_setting('app.quotation_rpc', true) = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'DRAFT' or new.revision_no <> 0
       or new.issued_at is not null or new.issued_by is not null then
      raise exception 'A new quotation must start as a draft';
    end if;
  else
    if new.status is distinct from old.status
       or new.revision_no is distinct from old.revision_no
       or new.issued_at is distinct from old.issued_at
       or new.issued_by is distinct from old.issued_by
       or new.work_order_id is distinct from old.work_order_id
       or new.user_id is distinct from old.user_id then
      raise exception 'A quotation is issued or revised through the Issue and New revision actions';
    end if;
  end if;
  return new;
end;
$$;

create trigger quotations_guard_trg
  before insert or update on quotations
  for each row execute function quotations_guard();

-- ── Row level security ──────────────────────────────────────────────────────
alter table quotations enable row level security;
alter table quotation_lines enable row level security;

grant select, insert, update on quotations, quotation_lines to authenticated;

-- Profile id of the signed-in user (null when signed out or deactivated).
create or replace function quotation_caller_id()
returns bigint
language sql
stable
security definer
set search_path = daily_report_shipyard, public
as $$
  select id from profiles where auth_user_id = auth.uid() and deleted_at is null limit 1;
$$;

grant execute on function quotation_caller_id() to authenticated;

-- Can the signed-in user see this quotation? PPIC, MASTER and MANAGER see all
-- of them. Finance sees a quotation once it is issued, never a draft.
create or replace function quotation_readable(p_quotation_id bigint)
returns boolean
language sql
stable
security definer
set search_path = daily_report_shipyard, public
as $$
  select exists (
    select 1 from quotations q
    where q.id = p_quotation_id
      and (
        admin_caller_role() in ('PPIC', 'MASTER', 'MANAGER')
        or (admin_caller_role() = 'FINANCE' and q.status in ('ISSUED', 'SUPERSEDED'))
      )
  );
$$;

grant execute on function quotation_readable(bigint) to authenticated;

-- Can the signed-in user edit this quotation's contents right now?
create or replace function quotation_editable(p_quotation_id bigint)
returns boolean
language sql
stable
security definer
set search_path = daily_report_shipyard, public
as $$
  select exists (
    select 1 from quotations q
    where q.id = p_quotation_id
      and q.deleted_at is null
      and q.status = 'DRAFT'
      and admin_caller_role() in ('PPIC', 'MASTER')
  );
$$;

grant execute on function quotation_editable(bigint) to authenticated;

create policy "quotations read" on quotations for select
  using (quotation_readable(id));
create policy "quotation lines read" on quotation_lines for select
  using (quotation_readable(quotation_id));

create policy "quotations insert" on quotations for insert
  with check (
    status = 'DRAFT'
    and admin_caller_role() in ('PPIC', 'MASTER')
    and user_id = quotation_caller_id()
  );
create policy "quotations update" on quotations for update
  using (quotation_editable(id))
  with check (status = 'DRAFT');

create policy "quotation lines insert" on quotation_lines for insert
  with check (quotation_editable(quotation_id));
create policy "quotation lines update" on quotation_lines for update
  using (quotation_editable(quotation_id))
  with check (quotation_editable(quotation_id));

-- The read-only report API role needs its own read policy on RLS tables.
do $$
declare
  v_role text := 'data_api_ro_daily_report_shipyard';
  t text;
begin
  if exists (select 1 from pg_roles where rolname = v_role) then
    foreach t in array array['quotations', 'quotation_lines'] loop
      execute format('grant select on daily_report_shipyard.%I to %I', t, v_role);
      if not exists (
        select 1 from pg_policies
        where schemaname = 'daily_report_shipyard' and tablename = t
          and policyname = 'data_api_ro read'
      ) then
        execute format(
          'create policy "data_api_ro read" on daily_report_shipyard.%I for select to %I using (true)',
          t, v_role);
      end if;
    end loop;
  end if;
end
$$;

-- ── Workflow functions ──────────────────────────────────────────────────────
-- Issue a draft: needs a number and at least one priced line. Locks it.
create or replace function issue_quotation(p_quotation_id bigint)
returns void
language plpgsql
security definer
set search_path = daily_report_shipyard, public
as $$
declare
  v_q quotations%rowtype;
  v_caller bigint := quotation_caller_id();
begin
  if admin_caller_role() not in ('PPIC', 'MASTER') then
    raise exception 'Access denied: PPIC or MASTER role required';
  end if;

  select * into v_q from quotations where id = p_quotation_id and deleted_at is null for update;
  if not found then
    raise exception 'Quotation not found';
  end if;
  if v_q.status <> 'DRAFT' then
    raise exception 'Only a draft quotation can be issued';
  end if;
  if btrim(coalesce(v_q.quotation_number, '')) = '' then
    raise exception 'Enter the quotation number before issuing';
  end if;
  if v_q.quotation_date is null then
    raise exception 'Enter the quotation date before issuing';
  end if;
  if not exists (
    select 1 from quotation_lines l
    where l.quotation_id = p_quotation_id and l.deleted_at is null and l.unit_price is not null
  ) then
    raise exception 'Price at least one work detail before issuing';
  end if;

  perform set_config('app.quotation_rpc', 'on', true);
  update quotations
     set status = 'ISSUED', issued_at = now(), issued_by = v_caller, updated_by = v_caller
   where id = p_quotation_id;
  perform set_config('app.quotation_rpc', 'off', true);
end;
$$;

grant execute on function issue_quotation(bigint) to authenticated;

-- Start the next revision of an issued quotation. Work details cancelled since
-- it was issued are left out of the new draft. Returns the new quotation id.
create or replace function revise_quotation(p_quotation_id bigint)
returns bigint
language plpgsql
security definer
set search_path = daily_report_shipyard, public
as $$
declare
  v_q quotations%rowtype;
  v_caller bigint := quotation_caller_id();
  v_new_id bigint;
begin
  if admin_caller_role() not in ('PPIC', 'MASTER') then
    raise exception 'Access denied: PPIC or MASTER role required';
  end if;

  select * into v_q from quotations where id = p_quotation_id and deleted_at is null for update;
  if not found then
    raise exception 'Quotation not found';
  end if;
  if v_q.status <> 'ISSUED' then
    raise exception 'Only an issued quotation can be revised';
  end if;

  perform set_config('app.quotation_rpc', 'on', true);

  update quotations set status = 'SUPERSEDED', updated_by = v_caller where id = p_quotation_id;

  insert into quotations (
    work_order_id, revision_no, status, quotation_number, quotation_date, place,
    dock_time, type_of_work, vessel_class, year_built, length_overall,
    breadth_moulded, depth_moulded, owner_name, owner_address, attn, mobile,
    phone, email, cc, terms, user_id, updated_by
  )
  values (
    v_q.work_order_id, v_q.revision_no + 1, 'DRAFT', v_q.quotation_number, v_q.quotation_date, v_q.place,
    v_q.dock_time, v_q.type_of_work, v_q.vessel_class, v_q.year_built, v_q.length_overall,
    v_q.breadth_moulded, v_q.depth_moulded, v_q.owner_name, v_q.owner_address, v_q.attn, v_q.mobile,
    v_q.phone, v_q.email, v_q.cc, v_q.terms, v_caller, v_caller
  )
  returning id into v_new_id;

  insert into quotation_lines (
    quotation_id, work_details_id, description, quantity, uom, unit_price, remarks, sort_order, updated_by
  )
  select v_new_id, l.work_details_id, l.description, l.quantity, l.uom, l.unit_price, l.remarks, l.sort_order, v_caller
    from quotation_lines l
    join work_details wd on wd.id = l.work_details_id
   where l.quotation_id = p_quotation_id
     and l.deleted_at is null
     and wd.deleted_at is null
     and wd.cancelled_at is null;

  perform set_config('app.quotation_rpc', 'off', true);
  return v_new_id;
end;
$$;

grant execute on function revise_quotation(bigint) to authenticated;
