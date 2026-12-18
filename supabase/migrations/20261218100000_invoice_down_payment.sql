-- ============================================================================
-- Invoice down payment (DP): an amount already paid in advance, deducted from
-- what is still to be collected.
--
-- Target schema: daily_report_shipyard.
--
-- Used for New Building invoices, where Finance bills the full work value and
-- shows the DP received earlier as a deduction. Tax is still computed on the
-- full amount before the DP, so total_price_before, ppn and pph_23 keep their
-- meaning; only total_price_after changes:
--
--   total_price_after = total_price_before - down_payment + ppn - pph_23
--
-- One DP per invoice, so a single amount is enough: no DP date or number is
-- recorded. The "New Building only" rule is enforced by the screens, not here.
-- Existing invoices get 0, so nothing changes for them.
-- ============================================================================

set search_path to daily_report_shipyard;

alter table invoice_details
  add column if not exists down_payment numeric not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'invoice_details_down_payment_nonneg'
      and conrelid = 'daily_report_shipyard.invoice_details'::regclass
  ) then
    alter table invoice_details
      add constraint invoice_details_down_payment_nonneg check (down_payment >= 0);
  end if;
end $$;

comment on column invoice_details.down_payment is
  'Down payment already received, in IDR. Deducted in total_price_after; tax (ppn, pph_23) is computed on total_price_before, i.e. before the DP.';
