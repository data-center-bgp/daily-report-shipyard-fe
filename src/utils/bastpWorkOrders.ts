// The work orders a BASTP was made for.
//
// A BASTP normally gets them from its work details. A BASTP made from general
// services alone has no work details, so the work order it was made for is
// stored in `bastp_work_orders` instead (see the 20261218110000 migration).
// Callers use this one list so the two sources are never read separately.

export interface WorkOrderLike {
  id: number;
  shipyard_wo_number?: string | null;
  customer_wo_number?: string | null;
  work_type?: string | null;
}

interface BastpWorkOrderSource<T extends WorkOrderLike> {
  bastp_work_details?: Array<{
    deleted_at?: string | null;
    work_details?: { work_order?: T | null } | null;
  }> | null;
  bastp_work_orders?: Array<{
    deleted_at?: string | null;
    work_order?: T | null;
  }> | null;
}

/**
 * Work orders of the BASTP's work details first, then any linked directly,
 * each work order once.
 */
export function bastpWorkOrders<T extends WorkOrderLike>(
  bastp: BastpWorkOrderSource<T> | null | undefined,
): T[] {
  if (!bastp) return [];
  const seen = new Set<number>();
  const result: T[] = [];
  const add = (wo: T | null | undefined) => {
    if (!wo || seen.has(wo.id)) return;
    seen.add(wo.id);
    result.push(wo);
  };
  (bastp.bastp_work_details ?? []).forEach((bwd) => {
    if (!bwd.deleted_at) add(bwd.work_details?.work_order);
  });
  (bastp.bastp_work_orders ?? []).forEach((link) => {
    if (!link.deleted_at) add(link.work_order);
  });
  return result;
}

/**
 * Only the work order(s) linked directly to a BASTP made without work details.
 * Invoice screens use this: an invoice with work-detail lines already shows
 * the work order beside each line.
 */
export function linkedBastpWorkOrders<T extends WorkOrderLike>(
  bastp:
    | {
        bastp_work_orders?: Array<{
          deleted_at?: string | null;
          work_order?: T | null;
        }> | null;
      }
    | null
    | undefined,
): T[] {
  return (bastp?.bastp_work_orders ?? [])
    .filter((link) => !link.deleted_at && link.work_order)
    .map((link) => link.work_order as T);
}

/** The embed to add to a `bastp` select so `bastpWorkOrders` sees the links. */
export const BASTP_WORK_ORDERS_SELECT = `bastp_work_orders (
    id,
    deleted_at,
    work_order:work_order_id (
      id,
      shipyard_wo_number,
      customer_wo_number,
      work_type,
      shipyard_wo_date,
      customer_wo_date,
      work_location,
      kapro:kapro_id (
        id,
        kapro_name
      )
    )
  )`;
