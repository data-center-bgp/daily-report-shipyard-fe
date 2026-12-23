// One invoice can cover several BASTPs of the same vessel.
//
// `invoice_details.bastp_id` is the invoice's first BASTP; the table
// `invoice_bastps` lists all of them (see the 20261223100000 migration). The
// invoice pages read the first BASTP as before, and this file builds the rest:
// the BASTPs an invoice covers, and one combined BASTP whose general services,
// scope totals and work orders are those of all of them, so the totals and the
// print add up without every screen knowing about several BASTPs.

import { supabase } from "../lib/supabase";
import type { BastpScopeTotal } from "../types/bastp.types";
import type { Invoice, InvoiceBastp } from "../types/invoiceTypes";
import { scopeTotalsByScopeId } from "./scopeTotals";

// The BASTP fields the invoice pages read.
export const INVOICE_BASTP_SELECT = `
  id,
  number,
  date,
  status,
  vessel_id,
  storage_path,
  bastp_upload_date,
  form_penawaran_storage_path,
  form_penawaran_uploaded_at,
  vessel:vessel_id (
    id,
    name,
    type,
    company
  ),
  bastp_work_orders (
    id,
    deleted_at,
    work_order:work_order_id (
      id,
      shipyard_wo_number,
      customer_wo_number,
      work_type
    )
  ),
  bastp_scope_totals (
    id,
    work_scope_id,
    quantity,
    uom,
    remarks,
    unit_price,
    payment_price,
    deleted_at,
    work_scope:work_scope_id (
      id,
      work_scope
    )
  ),
  general_services (
    id,
    bastp_id,
    service_type_id,
    start_date,
    close_date,
    total_days,
    quantity,
    unit_price,
    payment_price,
    remarks,
    service_type:service_type_id (
      id,
      service_name,
      display_order,
      uom
    )
  )
`;

interface BastpParts {
  bastp_work_details?: unknown[] | null;
  bastp_work_orders?: unknown[] | null;
  bastp_scope_totals?: BastpScopeTotal[] | null;
  general_services?: unknown[] | null;
}

/**
 * One BASTP standing for all of them: the first BASTP's own fields (number,
 * documents, vessel) with the general services, scope totals and work orders
 * of every BASTP. A single BASTP is returned unchanged.
 */
export function mergeBastps<T extends BastpParts>(bastps: T[]): T {
  const [first] = bastps;
  if (bastps.length <= 1) return first;
  return {
    ...first,
    // Only the screens that read work details carry them.
    ...(bastps.some((b) => b.bastp_work_details)
      ? { bastp_work_details: bastps.flatMap((b) => b.bastp_work_details || []) }
      : {}),
    bastp_work_orders: bastps.flatMap((b) => b.bastp_work_orders || []),
    // Each BASTP's own scope totals are de-duplicated first; the same scope
    // on two BASTPs stays two lines.
    bastp_scope_totals: bastps.flatMap((b) => [
      ...scopeTotalsByScopeId(b.bastp_scope_totals).values(),
    ]),
    general_services: bastps.flatMap((b) => b.general_services || []),
  };
}

type InvoiceWithBastps = Pick<Invoice, "bastp" | "bastps" | "invoice_bastps">;

/**
 * Fills `invoice.bastps` with every BASTP the invoice covers (the first one
 * first) and replaces `invoice.bastp` with the combined BASTP, so the existing
 * totals, general services and scope totals include all of them.
 */
export async function attachInvoiceBastps<T extends InvoiceWithBastps>(
  invoice: T,
): Promise<T> {
  const first = invoice.bastp;
  const extraIds = (invoice.invoice_bastps || [])
    .map((link) => link.bastp_id)
    .filter((id) => id !== first?.id);

  if (!first || extraIds.length === 0) {
    invoice.bastps = first ? [first] : [];
    return invoice;
  }

  const { data, error } = await supabase
    .from("bastp")
    .select(INVOICE_BASTP_SELECT)
    .in("id", extraIds)
    .is("deleted_at", null);
  if (error) throw error;

  const found = (data || []) as unknown as InvoiceBastp[];
  const extras = extraIds
    .map((id) => found.find((b) => b.id === id))
    .filter((b): b is InvoiceBastp => !!b);
  invoice.bastps = [first, ...extras];
  invoice.bastp = mergeBastps(invoice.bastps);
  return invoice;
}

/** The live invoice a BASTP is on, if any. */
export async function findInvoiceIdForBastp(
  bastpId: number | string,
): Promise<number | null> {
  const { data, error } = await supabase
    .from("invoice_bastps")
    .select("invoice:invoice_id ( id, deleted_at )")
    .eq("bastp_id", bastpId);
  if (error) throw error;
  type LiveInvoice = { id: number; deleted_at: string | null } | null;
  const rows = (data || []) as unknown as {
    invoice: LiveInvoice | LiveInvoice[];
  }[];
  for (const row of rows) {
    const invoice = Array.isArray(row.invoice) ? row.invoice[0] : row.invoice;
    if (invoice && !invoice.deleted_at) return invoice.id;
  }
  return null;
}
