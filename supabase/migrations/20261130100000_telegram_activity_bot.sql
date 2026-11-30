-- Telegram activity bot: tells one person (via a Telegram bot) what other users
-- did in the app. Three kinds of message, all produced by the
-- `telegram-activity-bot` Edge Function:
--
--   1. an instant ping for important events (an AFTER INSERT trigger on
--      activity_logs calls the function through pg_net),
--   2. a batched digest of everything else, every 10 minutes (pg_cron),
--   3. a daily summary at 16:00 WIB (pg_cron, 09:00 UTC).
--
-- Nothing here is sent until two Vault secrets exist (`telegram_bot_url` and
-- `telegram_bot_secret`); without them every function below quietly does
-- nothing, so applying this migration alone changes no behaviour.
--
-- The trigger never blocks or fails the write it is attached to: pg_net only
-- queues the request (and only once the transaction commits), and any error is
-- swallowed.

set search_path to daily_report_shipyard;

-- ---------------------------------------------------------------------------
-- Settings: who is left out, and how far the digest has got.
-- ---------------------------------------------------------------------------

create table if not exists telegram_bot_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- No policies on purpose: only the service role and the SECURITY DEFINER
-- functions below can read or change it.
alter table telegram_bot_settings enable row level security;

insert into telegram_bot_settings (key, value)
values
  -- Comma-separated profile ids whose activity is never reported (the owner's own account).
  ('excluded_user_ids', '2'),
  -- The digest starts from "now", not from the beginning of the log.
  ('digest_last_log_id', (select coalesce(max(id), 0)::text from activity_logs))
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------

create or replace function telegram_is_excluded(p_user_id bigint)
returns boolean
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  select p_user_id is not null
    and exists (
      select 1
      from telegram_bot_settings s
      where s.key = 'excluded_user_ids'
        and p_user_id::text = any (string_to_array(replace(s.value, ' ', ''), ','))
    );
$$;

-- Which log rows deserve an instant ping. Everything else is batched into the
-- digest, so bulk work (material control, progress reports) never floods the chat.
create or replace function telegram_is_important(
  p_table text,
  p_action text,
  p_description text
)
returns boolean
language sql
immutable
as $$
  select case
    -- Review decisions; the automatic 2-day verifications are digest material.
    when p_table = 'work_verification'
      then coalesce(p_description, '') !~* '^automatically'
    -- Removals of core records.
    when p_action = 'delete'
      then p_table in ('work_order', 'work_details', 'bastp', 'invoice_details',
                       'projects', 'docking_plans', 'vessel_readiness_forms')
    -- New core records.
    when p_action = 'create'
      then p_table in ('work_order', 'bastp', 'invoice_details', 'projects',
                       'docking_plans', 'vessel_readiness_forms')
    -- Changes to work orders, plans and readiness forms.
    when p_action = 'update' and p_table in ('work_order', 'docking_plans', 'vessel_readiness_forms')
      then true
    -- Status moves on BASTP and invoices (plain edits stay in the digest).
    when p_action = 'update' and p_table in ('bastp', 'invoice_details')
      then coalesce(p_description, '') ~* '^(marked|reverted|approved|rejected|sent back|cancel)'
    else false
  end;
$$;

-- ---------------------------------------------------------------------------
-- Calling the Edge Function
-- ---------------------------------------------------------------------------

create or replace function telegram_call(p_body jsonb)
returns bigint
language plpgsql
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
declare
  v_url text;
  v_secret text;
begin
  select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'telegram_bot_url';
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'telegram_bot_secret';

  -- Not set up yet: do nothing.
  if v_url is null or v_secret is null then
    return null;
  end if;

  return net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-bot-secret', v_secret
    ),
    body := p_body,
    timeout_milliseconds := 20000
  );
end;
$$;

create or replace function telegram_notify_activity()
returns trigger
language plpgsql
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
begin
  if telegram_is_important(new.table_name, new.action, new.description)
     and not telegram_is_excluded(new.user_id) then
    perform telegram_call(jsonb_build_object('action', 'instant', 'log_id', new.id));
  end if;
  return new;
exception when others then
  -- Reporting must never break the write it is reporting on.
  return new;
end;
$$;

drop trigger if exists trg_telegram_notify_activity on activity_logs;
create trigger trg_telegram_notify_activity
  after insert on activity_logs
  for each row
  execute function telegram_notify_activity();

-- ---------------------------------------------------------------------------
-- Reads for the digest and the daily summary. Aggregated in SQL so the Edge
-- Function never pages through thousands of rows (and PostgREST's 1000-row cap
-- can't truncate a busy day).
-- ---------------------------------------------------------------------------

-- Everything since the last digest that isn't important or excluded, grouped.
-- The 30-second lag lets rows from in-flight transactions land before the
-- pointer moves past them.
create or replace function telegram_pending_digest()
returns table (
  user_id bigint,
  user_name text,
  role text,
  table_name text,
  action text,
  n bigint,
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
  )
  select f.user_id,
         max(f.user_name),
         max(p.role::text),
         f.table_name,
         f.action,
         count(*),
         (select max(x.id) from fresh x),
         (select min(x.created_at) from fresh x),
         (select max(x.created_at) from fresh x)
  from fresh f
  left join profiles p on p.id = f.user_id
  group by f.user_id, f.table_name, f.action;
$$;

-- Called only after Telegram accepted the digest, so a failed send is retried
-- on the next run instead of being lost.
create or replace function telegram_advance_digest(p_id bigint)
returns void
language sql
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  update telegram_bot_settings
     set value = greatest(value::bigint, p_id)::text,
         updated_at = now()
   where key = 'digest_last_log_id';
$$;

create or replace function telegram_activity_counts(p_from timestamptz, p_to timestamptz)
returns table (
  user_id bigint,
  user_name text,
  role text,
  table_name text,
  action text,
  n bigint
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  select a.user_id,
         max(a.user_name),
         max(p.role::text),
         a.table_name,
         a.action,
         count(*)
  from activity_logs a
  left join profiles p on p.id = a.user_id
  where a.deleted_at is null
    and a.created_at >= p_from
    and a.created_at < p_to
    and not telegram_is_excluded(a.user_id)
  group by a.user_id, a.table_name, a.action;
$$;

create or replace function telegram_important_events(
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
  total bigint
)
language sql
stable
security definer
set search_path = daily_report_shipyard, pg_temp
as $$
  select e.created_at, e.user_name, e.role, e.table_name, e.action, e.description, e.total
  from (
    select a.created_at,
           a.user_name,
           p.role::text as role,
           a.table_name,
           a.action,
           a.description,
           count(*) over () as total
    from activity_logs a
    left join profiles p on p.id = a.user_id
    where a.deleted_at is null
      and a.created_at >= p_from
      and a.created_at < p_to
      and not telegram_is_excluded(a.user_id)
      and telegram_is_important(a.table_name, a.action, a.description)
  ) e
  order by e.created_at
  limit p_limit;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what. Only the Edge Function (service role) and the trigger and
-- cron jobs (which run as the function owner) use these.
-- ---------------------------------------------------------------------------

revoke all on function telegram_is_excluded(bigint) from public, anon, authenticated;
revoke all on function telegram_call(jsonb) from public, anon, authenticated;
revoke all on function telegram_notify_activity() from public, anon, authenticated;
revoke all on function telegram_pending_digest() from public, anon, authenticated;
revoke all on function telegram_advance_digest(bigint) from public, anon, authenticated;
revoke all on function telegram_activity_counts(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function telegram_important_events(timestamptz, timestamptz, integer) from public, anon, authenticated;

grant execute on function telegram_pending_digest() to service_role;
grant execute on function telegram_advance_digest(bigint) to service_role;
grant execute on function telegram_activity_counts(timestamptz, timestamptz) to service_role;
grant execute on function telegram_important_events(timestamptz, timestamptz, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Schedules. pg_cron runs in UTC; 09:00 UTC is 16:00 WIB (Jakarta has no DST).
-- The project is shared with other apps, so these jobs carry a clear prefix.
-- ---------------------------------------------------------------------------

select cron.schedule(
  'shipyard-telegram-digest',
  '*/10 * * * *',
  $cron$ select daily_report_shipyard.telegram_call('{"action":"digest"}'::jsonb) $cron$
);

select cron.schedule(
  'shipyard-telegram-daily',
  '0 9 * * *',
  $cron$ select daily_report_shipyard.telegram_call('{"action":"daily"}'::jsonb) $cron$
);
