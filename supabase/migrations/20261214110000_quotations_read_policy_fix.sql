-- Fix for 20261214100000_quotations.sql.
--
-- The "quotations read" policy called quotation_readable(id), which looks the
-- quotation up again by id. Inserting a quotation and asking for the new row
-- back (INSERT ... RETURNING, which the app does) also has to pass the read
-- policy, and a statement cannot see its own just-inserted row through that
-- lookup, so every new quotation was rejected with "violates row-level
-- security policy".
--
-- The read policy on the quotations table now checks the row's own columns.
-- Same visibility as before: PPIC, MASTER and MANAGER see every quotation;
-- FINANCE sees issued and replaced ones, never drafts. Lines keep the lookup
-- through quotation_readable(), which is fine because their parent already
-- exists when a line is written.

set search_path = daily_report_shipyard, public;

drop policy if exists "quotations read" on quotations;

create policy "quotations read" on quotations for select
  using (
    admin_caller_role() in ('PPIC', 'MASTER', 'MANAGER')
    or (admin_caller_role() = 'FINANCE' and status in ('ISSUED', 'SUPERSEDED'))
  );
