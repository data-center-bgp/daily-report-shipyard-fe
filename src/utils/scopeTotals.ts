import type { BastpScopeTotal } from "../types/bastp.types";

// A scope total bills a whole work scope of a BASTP as one quantity, for
// example "Steelwork 204.780 Kg", instead of pricing each work detail. Only
// New Building work uses it: that is where whole scopes are billed by weight.
// The rule lives in the screens, not the database, so it can widen later with
// a one-line change here.
export const SCOPE_TOTAL_WORK_TYPE = "New Building";

export const isScopeTotalWorkType = (workType: string | null | undefined) =>
  workType === SCOPE_TOTAL_WORK_TYPE;

// The units a scope can be billed by. A dropdown keeps spelling the same on
// every document, like the Bulan unit on general services.
export const SCOPE_TOTAL_UOMS = ["Kg", "Ton", "Ls", "M", "M2", "Unit"] as const;

const formatQuantity = (value: number | string | null | undefined): string =>
  (Math.round((Number(value) || 0) * 100) / 100).toLocaleString("id-ID");

// e.g. "204.780 Kg"
export const formatScopeTotalQuantity = (
  total: Pick<BastpScopeTotal, "quantity" | "uom">,
): string => `${formatQuantity(total.quantity)} ${total.uom}`;

// Active (not deleted) scope totals of a BASTP, keyed by work scope id.
export const scopeTotalsByScopeId = (
  totals: BastpScopeTotal[] | null | undefined,
): Map<number, BastpScopeTotal> =>
  new Map(
    (totals || [])
      .filter((t) => !t.deleted_at)
      .map((t) => [t.work_scope_id, t] as const),
  );

// Active (not deleted) scope totals, in order. Unlike the map above, two lines
// for the same scope stay two lines: an invoice covering several BASTPs can
// bill the same scope once on each.
export const activeScopeTotals = <T extends { deleted_at?: string | null }>(
  totals: T[] | null | undefined,
): T[] => (totals || []).filter((t) => !t.deleted_at);

// ── Invoice pricing ─────────────────────────────────────────────────────────
// Finance prices a scope total either per unit (Rp per Kg) or as one amount.
// Whichever is typed, the other follows, and the amount stays exact: typing a
// total of Rp 4.500.000.000 for 204.780 Kg keeps that amount to the rupiah,
// with the per-unit price shown as the exact quotient.

export interface ScopeTotalPrice {
  id: number;
  // The BASTP this scope total belongs to; an invoice can cover several.
  bastp_id: number;
  bastp_number?: string;
  work_scope_id: number;
  name: string;
  quantity: number;
  uom: string;
  remarks: string;
  unit_price: number;
  payment_price: number;
  // What the unit price box shows. Kept as typed so a half-written decimal
  // ("21975.") survives a re-render.
  unit_text: string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

const unitText = (unitPrice: number) =>
  unitPrice > 0 ? String(round2(unitPrice)) : "";

export const toScopeTotalPrice = (
  total: BastpScopeTotal,
  name: string,
  priced: boolean,
): ScopeTotalPrice => {
  const quantity = Number(total.quantity) || 0;
  const unit_price = priced ? Number(total.unit_price) || 0 : 0;
  const payment_price = priced ? Number(total.payment_price) || 0 : 0;
  return {
    id: total.id,
    bastp_id: total.bastp_id,
    work_scope_id: total.work_scope_id,
    name,
    quantity,
    uom: total.uom,
    remarks: total.remarks || "",
    unit_price,
    payment_price,
    unit_text: unitText(unit_price),
  };
};

// The unit price box: digits and one decimal point.
export const scopeUnitPriceChange = (
  line: ScopeTotalPrice,
  text: string,
): ScopeTotalPrice => {
  const [whole, ...rest] = text.replace(/[^\d.]/g, "").split(".");
  const clean = rest.length > 0 ? `${whole}.${rest.join("")}` : whole;
  const unit_price = parseFloat(clean) || 0;
  return {
    ...line,
    unit_text: clean,
    unit_price,
    payment_price: Math.round(unit_price * line.quantity),
  };
};

// The amount box: whole rupiah, and the unit price becomes amount / quantity.
export const scopeTotalPriceChange = (
  line: ScopeTotalPrice,
  text: string,
): ScopeTotalPrice => {
  const digits = text.replace(/\D/g, "");
  const payment_price = digits === "" ? 0 : parseInt(digits, 10);
  const unit_price = line.quantity > 0 ? payment_price / line.quantity : 0;
  return {
    ...line,
    payment_price,
    unit_price,
    unit_text: unitText(unit_price),
  };
};
