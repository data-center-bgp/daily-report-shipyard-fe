-- ============================================================================
-- Keel Laying and Launching become billable general services.
--
-- They were date-only services (one date, no quantity, no price, never on an
-- invoice). The land-rental charge is billed, though: Keel Laying by the month
-- ("Biaya Sewa Lahan ... 34 Bulan") and Launching as a lump sum (1 Ls). So:
--
-- 1. general_service_types.uom accepts 'bulan' (months) next to the others.
--    A month line is a plain quantity with no dates, like Kali and Ls; the
--    dates it covers are written in the line's remarks.
-- 2. Keel Laying becomes a 'bulan' type and Launching an 'ls' type. Only one
--    production BASTP holds either today (TB TRAWANG TUNGGA, 0398/HR-PPIC/XI/
--    2026); its rows are corrected in the same change, since a date-only row
--    has no quantity to bill.
--
-- The 'date' unit stays valid, with no service type using it for now.
-- ============================================================================

set search_path to daily_report_shipyard;

alter table general_service_types
  drop constraint general_service_types_uom_check;
alter table general_service_types
  add constraint general_service_types_uom_check
  check (uom = any (array['day', 'ton', 'kali', 'ls', 'bulan', 'date']));

update general_service_types set uom = 'bulan', updated_at = now()
where service_code = 'KEEL_LAYING';

update general_service_types set uom = 'ls', updated_at = now()
where service_code = 'LAUNCHING';
