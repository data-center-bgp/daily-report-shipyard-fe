# telegram-activity-bot

Tells one person on Telegram what other users did in the shipyard app. Your own
account is left out (`telegram_bot_settings.excluded_user_ids`).

| Message | When | What |
|---|---|---|
| Instant ping | right after the action | Important events only, each with its vessel, work order and work detail: review decisions, deletions of core records, new work orders / BASTPs / invoices / projects / plans / readiness forms, BASTP and invoice status moves. The rule is `telegram_is_important()` in the migration. |
| Digest | every 10 minutes, only if something happened | Everything else, grouped by user and then by vessel, with the work orders the actions were on. |
| Daily summary | 16:00 WIB | Every vessel updated that day with its overall picture (work orders, work details and average progress, BASTP, invoices), then actions per user, key events, and the total at the same time yesterday. |
| `/summary` | on demand | The same summary, for today so far. |

## Which vessel an action belongs to

`telegram_log_context()` traces each log row to a vessel from the record it points at: work
details, progress reports, verifications and material control via their work order; BASTP,
projects and readiness forms directly; invoices via their BASTP; plans via the plan. A row whose
record was removed falls back to the ids inside the logged JSON. Master data (materials) has no vessel.

`telegram_vessel_overview()` builds the per-vessel picture in the daily summary. Scope: the
project(s) whose work orders were touched that day, or the vessel's latest project if it was only
touched through a BASTP or invoice. Progress follows the Project page: a work order is the average
of its active work details' latest report (0 when none), and "done" means 100%.

## How it fits together

- `activity_logs` is the source: the app already writes a row per action.
- An `AFTER INSERT` trigger on `activity_logs` calls this function through `pg_net`
  for important rows. It never blocks or fails the write.
- Two `pg_cron` jobs (`shipyard-telegram-digest`, `shipyard-telegram-daily`) call it for
  the digest and the summary. pg_cron is UTC, so 16:00 WIB is `0 9 * * *`.
- The database finds the function's address and shared secret in Supabase Vault
  (`telegram_bot_url`, `telegram_bot_secret`). Without them nothing is sent.
- Telegram calls the function for `/start`, `/summary` and `/help` (webhook, registered
  by the `setup` action). Only the configured chat is ever obeyed.

## Setup

1. In Telegram, talk to **@BotFather**: `/newbot`, pick a name and a username. Keep the token private.
2. Set the secrets (the token goes in your terminal, never in chat or in git):

   ```powershell
   npx supabase secrets set TELEGRAM_BOT_TOKEN=<token from BotFather>
   npx supabase secrets set TELEGRAM_BOT_SECRET=<a long random string>
   ```

3. Deploy the function and apply the migration:

   ```powershell
   npx supabase functions deploy telegram-activity-bot
   npx supabase db push
   ```

4. Store the same random string and the function's address in Vault (SQL editor):

   ```sql
   select vault.create_secret('<the same random string>', 'telegram_bot_secret');
   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/telegram-activity-bot', 'telegram_bot_url');
   ```

5. Register the webhook once (`POST` with header `x-bot-secret`, body `{"action":"setup"}`).
6. Send `/start` to your bot. It answers with your chat id; then:

   ```powershell
   npx supabase secrets set TELEGRAM_CHAT_ID=<your chat id>
   ```

7. Check it with `{"action":"test"}`.

## Changing things

- **Who is left out:** `update telegram_bot_settings set value = '2,15' where key = 'excluded_user_ids';`
- **What counts as important:** edit `telegram_is_important()` (a new migration).
- **Summary time:** `select cron.alter_job(job_id := (select jobid from cron.job where jobname = 'shipyard-telegram-daily'), schedule := '0 10 * * *');` (UTC).
- **Stop everything:** `select cron.unschedule('shipyard-telegram-digest'); select cron.unschedule('shipyard-telegram-daily'); drop trigger trg_telegram_notify_activity on daily_report_shipyard.activity_logs;`
