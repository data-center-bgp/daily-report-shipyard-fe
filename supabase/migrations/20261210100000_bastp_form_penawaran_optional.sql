-- ============================================================================
-- Form Penawaran is no longer a gate for VERIFIED -> READY_FOR_INVOICE.
--
-- Staff asked for the upload to become optional: it can still be attached to a
-- BASTP, but a BASTP no longer waits for it before it can be invoiced. The
-- gate lived only in the app (BASTP.tsx auto-promotion), never in the
-- database, so this migration only corrects the column documentation written
-- by 20260729150000_bastp_form_penawaran_upload.sql.
-- ============================================================================

set search_path to daily_report_shipyard;

comment on column bastp.form_penawaran_storage_path is
  'Storage path (bucket "bastp") of the uploaded Form Penawaran PDF. Null until uploaded. Optional: it no longer gates VERIFIED -> READY_FOR_INVOICE (only materials submission does).';
