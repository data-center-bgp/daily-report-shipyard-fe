-- Telegram activity bot, part 2: say which vessel and work order each action
-- was about, and give the daily summary an overall picture per vessel (work
-- orders -> work details -> BASTP -> invoices).
--
-- Adds:
--   telegram_log_context(ids)          vessel / work order / work detail for log rows
--   telegram_vessel_overview(from,to)  overall progress of every vessel touched in a window
-- and replaces the three read functions from 20261130100000 so they carry the
-- vessel and the work order numbers. Their result types change, so they are
-- dropped and recreated.
--
-- "Which vessel" is resolved from the record the log row points at: work details,
-- progress reports, verifications and material control through their work order;
-- BASTP, projects and readiness forms directly; invoices through their BASTP;
-- plans through the plan. A row whose record was removed falls back to the ids
-- inside the logged JSON.

set search_path to daily_report_shipyard;

-- ---------------------------------------------------------------------------
-- Which vessel / work order a log row is about
-- ---------------------------------------------------------------------------

create or replace function telegram_log_context(p_ids bigint[])
returns table (
  log_id bigint,
  vessel_id bigint,
  vessel_name text,
  work_order_id bigint,
  work_order_number text,
  project_id bigint,
  bastp_id bigint,
  work_detail text
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  with l as (
    select a.id, a.table_name, a.record_id, coalesce(a.new_data, a.old_data) as d
    from activity_logs a
    where a.id = any (p_ids)
  ),
  s1 as (
    select
      l.id,
      coalesce(wp.work_details_id, wv.work_details_id, mc.work_details_id,
               bwd.work_details_id, wdd.id,
               nullif(l.d ->> 'work_details_id', '')::bigint) as wd_id,
      coalesce(b.id, bwd.bastp_id, mc.bastp_id, inv.bastp_id,
               nullif(l.d ->> 'bastp_id', '')::bigint) as bastp_id,
      coalesce(woo.id, wdd.work_order_id, inv.work_order_id,
               nullif(l.d ->> 'work_order_id', '')::bigint) as wo_id,
      coalesce(b.vessel_id, rf.vessel_id, pr.vessel_id, dp.vessel_id, dpp.vessel_id,
               nullif(l.d ->> 'vessel_id', '')::bigint) as vessel_id,
      coalesce(pr.id, woo.project_id, rf.project_id,
               nullif(l.d ->> 'project_id', '')::bigint) as project_id
    from l
    left join work_progress wp on l.table_name = 'work_progress' and wp.id = l.record_id
    left join work_verification wv on l.table_name = 'work_verification' and wv.id = l.record_id
    left join material_control mc on l.table_name = 'material_control' and mc.id = l.record_id
    left join bastp_work_details bwd on l.table_name = 'bastp_work_details' and bwd.id = l.record_id
    left join bastp b on l.table_name = 'bastp' and b.id = l.record_id
    left join invoice_details inv on l.table_name = 'invoice_details' and inv.id = l.record_id
    left join work_details wdd on l.table_name = 'work_details' and wdd.id = l.record_id
    left join work_order woo on l.table_name = 'work_order' and woo.id = l.record_id
    left join projects pr on l.table_name = 'projects' and pr.id = l.record_id
    left join vessel_readiness_forms rf on l.table_name = 'vessel_readiness_forms' and rf.id = l.record_id
    left join docking_plans dp on l.table_name = 'docking_plans' and dp.id = l.record_id
    left join docking_plan_work_orders dpwo on l.table_name = 'docking_plan_work_orders' and dpwo.id = l.record_id
    left join docking_plan_work_details dpwd on l.table_name = 'docking_plan_work_details' and dpwd.id = l.record_id
    left join docking_plan_work_orders dpwd_wo on dpwd_wo.id = dpwd.plan_work_order_id
    left join docking_plans dpp on dpp.id = coalesce(dpwo.plan_id, dpwd_wo.plan_id)
  )
  select
    s1.id,
    coalesce(s1.vessel_id, wo.vessel_id, bb.vessel_id),
    v.name,
    wo.id,
    wo.shipyard_wo_number,
    coalesce(s1.project_id, wo.project_id),
    s1.bastp_id,
    wd.description
  from s1
  left join work_details wd on wd.id = s1.wd_id
  left join work_order wo on wo.id = coalesce(s1.wo_id, wd.work_order_id)
  left join bastp bb on bb.id = s1.bastp_id
  left join vessel v on v.id = coalesce(s1.vessel_id, wo.vessel_id, bb.vessel_id);
$$;

-- ---------------------------------------------------------------------------
-- Read functions, now carrying the vessel
-- ---------------------------------------------------------------------------

drop function if exists telegram_pending_digest();
drop function if exists telegram_activity_counts(timestamptz, timestamptz);
drop function if exists telegram_important_events(timestamptz, timestamptz, integer);

create function telegram_pending_digest()
returns table (
  user_id bigint,
  user_name text,
  role text,
  vessel_id bigint,
  vessel_name text,
  table_name text,
  action text,
  n bigint,
  work_orders text[],
  max_id bigint,
  first_at timestamptz,
  last_at timestamptz
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  with fresh as (
    select a.id, a.created_at, a.user_id, a.user_name, a.table_name, a.action
    from activity_logs a
    where a.deleted_at is null
      and a.id > (select s.value::bigint from telegram_bot_settings s where s.key = 'digest_last_log_id')
      and a.created_at <= now() - interval '30 seconds'
      and not telegram_is_excluded(a.user_id)
      and not telegram_is_important(a.table_name, a.action, a.description)
  ),
  ctx as (
    select * from telegram_log_context(array(select f.id from fresh f))
  )
  select f.user_id,
         max(f.user_name),
         max(p.role::text),
         c.vessel_id,
         max(c.vessel_name),
         f.table_name,
         f.action,
         count(*),
         coalesce(array_agg(distinct c.work_order_number) filter (where c.work_order_number is not null), '{}'),
         (select max(x.id) from fresh x),
         (select min(x.created_at) from fresh x),
         (select max(x.created_at) from fresh x)
  from fresh f
  left join ctx c on c.log_id = f.id
  left join profiles p on p.id = f.user_id
  group by f.user_id, c.vessel_id, f.table_name, f.action;
$$;

create function telegram_activity_counts(p_from timestamptz, p_to timestamptz)
returns table (
  user_id bigint,
  user_name text,
  role text,
  vessel_id bigint,
  vessel_name text,
  table_name text,
  action text,
  n bigint,
  work_orders text[]
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  with win as (
    select a.id, a.user_id, a.user_name, a.table_name, a.action
    from activity_logs a
    where a.deleted_at is null
      and a.created_at >= p_from
      and a.created_at < p_to
      and not telegram_is_excluded(a.user_id)
  ),
  ctx as (
    select * from telegram_log_context(array(select w.id from win w))
  )
  select w.user_id,
         max(w.user_name),
         max(p.role::text),
         c.vessel_id,
         max(c.vessel_name),
         w.table_name,
         w.action,
         count(*),
         coalesce(array_agg(distinct c.work_order_number) filter (where c.work_order_number is not null), '{}')
  from win w
  left join ctx c on c.log_id = w.id
  left join profiles p on p.id = w.user_id
  group by w.user_id, c.vessel_id, w.table_name, w.action;
$$;

create function telegram_important_events(
  p_from timestamptz,
  p_to timestamptz,
  p_limit integer default 40
)
returns table (
  created_at timestamptz,
  user_name text,
  role text,
  table_name text,
  action text,
  description text,
  vessel_name text,
  work_order_number text,
  total bigint
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  with ev as (
    select a.id, a.created_at, a.user_name, p.role::text as role, a.table_name, a.action, a.description,
           count(*) over () as total
    from activity_logs a
    left join profiles p on p.id = a.user_id
    where a.deleted_at is null
      and a.created_at >= p_from
      and a.created_at < p_to
      and not telegram_is_excluded(a.user_id)
      and telegram_is_important(a.table_name, a.action, a.description)
    order by a.created_at
    limit p_limit
  )
  select e.created_at, e.user_name, e.role, e.table_name, e.action, e.description,
         c.vessel_name, c.work_order_number, e.total
  from ev e
  left join telegram_log_context(array(select x.id from ev x)) c on c.log_id = e.id
  order by e.created_at;
$$;

-- One log row, for the instant ping.
create or replace function telegram_event_context(p_id bigint)
returns table (
  vessel_name text,
  work_order_number text,
  work_detail text
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  select c.vessel_name, c.work_order_number, c.work_detail
  from telegram_log_context(array[p_id]) c;
$$;

-- ---------------------------------------------------------------------------
-- Overall picture of every vessel that had activity in the window.
--
-- Scope: the project(s) whose work orders were touched in the window; for a
-- vessel touched only through a BASTP or invoice, its latest project; a vessel
-- with no project at all counts all of its work orders. Progress follows the
-- Project page: a work order is the average of its active (not cancelled) work
-- details' latest report, 0 when a work detail has none; "done" means 100%.
-- ---------------------------------------------------------------------------

create or replace function telegram_vessel_overview(p_from timestamptz, p_to timestamptz)
returns table (
  vessel_id bigint,
  vessel_name text,
  project_names text,
  wo_total bigint,
  wo_complete bigint,
  wd_total bigint,
  wd_avg numeric,
  wd_done bigint,
  wd_in_bastp bigint,
  bastp_total bigint,
  bastp_draft bigint,
  bastp_verified bigint,
  bastp_ready bigint,
  bastp_invoiced bigint,
  invoice_total bigint,
  invoice_paid bigint
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  with ids as (
    select coalesce(array_agg(a.id), '{}') as arr
    from activity_logs a
    where a.deleted_at is null
      and a.created_at >= p_from
      and a.created_at < p_to
      and not telegram_is_excluded(a.user_id)
  ),
  ctx as (
    select c.*
    from ids, telegram_log_context(ids.arr) c
    where c.vessel_id is not null
  ),
  vessels as (select distinct c.vessel_id from ctx c),
  touched as (
    select distinct c.vessel_id, wo.project_id
    from ctx c
    join work_order wo on wo.id = c.work_order_id and wo.deleted_at is null
    where wo.project_id is not null
  ),
  latest as (
    select distinct on (wo.vessel_id) wo.vessel_id, wo.project_id
    from work_order wo
    join projects p on p.id = wo.project_id and p.deleted_at is null
    where wo.deleted_at is null
      and wo.project_id is not null
      and wo.vessel_id in (select v.vessel_id from vessels v)
    order by wo.vessel_id, wo.project_id desc
  ),
  scope_projects as (
    select t.vessel_id, t.project_id from touched t
    union
    select l.vessel_id, l.project_id from latest l
    where not exists (select 1 from touched t where t.vessel_id = l.vessel_id)
  ),
  scope_wo as (
    select wo.id, wo.vessel_id
    from work_order wo
    join vessels v on v.vessel_id = wo.vessel_id
    where wo.deleted_at is null
      and (
        exists (select 1 from scope_projects sp
                where sp.vessel_id = wo.vessel_id and sp.project_id = wo.project_id)
        or not exists (select 1 from scope_projects sp where sp.vessel_id = wo.vessel_id)
      )
  ),
  scope_wd as (
    select wd.id, wd.work_order_id, s.vessel_id
    from work_details wd
    join scope_wo s on s.id = wd.work_order_id
    where wd.deleted_at is null and wd.cancelled_at is null
  ),
  latest_progress as (
    select distinct on (wp.work_details_id) wp.work_details_id, wp.progress_percentage
    from work_progress wp
    where wp.deleted_at is null
      and wp.work_details_id in (select w.id from scope_wd w)
    order by wp.work_details_id, wp.report_date desc, wp.created_at desc
  ),
  wd_prog as (
    select w.id, w.work_order_id, w.vessel_id,
           coalesce(lp.progress_percentage, 0)::numeric as p,
           exists (
             select 1 from bastp_work_details bwd
             join bastp b on b.id = bwd.bastp_id and b.deleted_at is null
             where bwd.work_details_id = w.id and bwd.deleted_at is null
           ) as in_bastp
    from scope_wd w
    left join latest_progress lp on lp.work_details_id = w.id
  ),
  wo_prog as (
    select s.vessel_id, s.id as wo_id, avg(w.p) as p
    from scope_wo s
    join wd_prog w on w.work_order_id = s.id
    group by s.vessel_id, s.id
  ),
  scope_bastp as (
    select b.id, b.vessel_id, b.status
    from bastp b
    join vessels v on v.vessel_id = b.vessel_id
    where b.deleted_at is null
      and (
        exists (
          select 1 from bastp_work_details bwd
          join wd_prog w on w.id = bwd.work_details_id
          where bwd.bastp_id = b.id and bwd.deleted_at is null
        )
        or b.id in (select c.bastp_id from ctx c where c.bastp_id is not null)
      )
  ),
  scope_invoice as (
    select i.id, sb.vessel_id, i.payment_status
    from invoice_details i
    join scope_bastp sb on sb.id = i.bastp_id
    where i.deleted_at is null
  )
  select
    v.vessel_id,
    vs.name,
    (select string_agg(distinct p.project_name, '; ')
       from scope_projects sp join projects p on p.id = sp.project_id
      where sp.vessel_id = v.vessel_id),
    (select count(*) from scope_wo s where s.vessel_id = v.vessel_id),
    (select count(*) from wo_prog x where x.vessel_id = v.vessel_id and x.p >= 100),
    (select count(*) from wd_prog w where w.vessel_id = v.vessel_id),
    (select round(avg(w.p), 1) from wd_prog w where w.vessel_id = v.vessel_id),
    (select count(*) from wd_prog w where w.vessel_id = v.vessel_id and w.p >= 100),
    (select count(*) from wd_prog w where w.vessel_id = v.vessel_id and w.p >= 100 and w.in_bastp),
    (select count(*) from scope_bastp b where b.vessel_id = v.vessel_id),
    (select count(*) from scope_bastp b where b.vessel_id = v.vessel_id and b.status = 'DRAFT'),
    (select count(*) from scope_bastp b where b.vessel_id = v.vessel_id and b.status = 'VERIFIED'),
    (select count(*) from scope_bastp b where b.vessel_id = v.vessel_id and b.status = 'READY_FOR_INVOICE'),
    (select count(*) from scope_bastp b where b.vessel_id = v.vessel_id and b.status = 'INVOICED'),
    (select count(*) from scope_invoice i where i.vessel_id = v.vessel_id),
    (select count(*) from scope_invoice i where i.vessel_id = v.vessel_id and i.payment_status is true)
  from vessels v
  join vessel vs on vs.id = v.vessel_id
  order by vs.name;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what: same as before, only the Edge Function (service role).
-- ---------------------------------------------------------------------------

revoke all on function telegram_log_context(bigint[]) from public, anon, authenticated;
revoke all on function telegram_event_context(bigint) from public, anon, authenticated;
revoke all on function telegram_vessel_overview(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function telegram_pending_digest() from public, anon, authenticated;
revoke all on function telegram_activity_counts(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function telegram_important_events(timestamptz, timestamptz, integer) from public, anon, authenticated;

grant execute on function telegram_event_context(bigint) to service_role;
grant execute on function telegram_vessel_overview(timestamptz, timestamptz) to service_role;
grant execute on function telegram_pending_digest() to service_role;
grant execute on function telegram_activity_counts(timestamptz, timestamptz) to service_role;
grant execute on function telegram_important_events(timestamptz, timestamptz, integer) to service_role;
