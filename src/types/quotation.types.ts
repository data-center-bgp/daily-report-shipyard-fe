export type QuotationStatus = "DRAFT" | "ISSUED" | "SUPERSEDED";

// Everything PPIC types into the header block of the printed quotation.
export interface QuotationHeaderFields {
  quotation_number: string;
  quotation_date: string;
  place: string;
  dock_time: string;
  type_of_work: string;
  vessel_class: string;
  year_built: string;
  length_overall: string;
  breadth_moulded: string;
  depth_moulded: string;
  owner_name: string;
  owner_address: string;
  attn: string;
  mobile: string;
  phone: string;
  email: string;
  cc: string;
  terms: string;
}

export const EMPTY_QUOTATION_HEADER: QuotationHeaderFields = {
  quotation_number: "",
  quotation_date: "",
  place: "Samarinda",
  dock_time: "",
  type_of_work: "",
  vessel_class: "",
  year_built: "",
  length_overall: "",
  breadth_moulded: "",
  depth_moulded: "",
  owner_name: "",
  owner_address: "",
  attn: "",
  mobile: "",
  phone: "",
  email: "",
  cc: "",
  terms: "",
};

export interface QuotationWorkOrder {
  id: number;
  // Both numbers can be missing on older work orders.
  shipyard_wo_number: string | null;
  customer_wo_number: string | null;
  // Some work orders were saved without a type, so it can be null.
  work_type: string | null;
  created_at: string;
  vessel: { id: number; name: string; type: string | null; company: string | null } | null;
}

export interface QuotationRow extends Partial<QuotationHeaderFields> {
  id: number;
  created_at: string;
  updated_at: string | null;
  work_order_id: number;
  revision_no: number;
  status: QuotationStatus;
  issued_at: string | null;
  user_id: number;
  work_order: QuotationWorkOrder | null;
  author: { name: string | null } | null;
  editor: { name: string | null } | null;
}

export interface QuotationLine {
  id: number;
  quotation_id: number;
  // A line is a work detail or a general service, never both.
  work_details_id: number | null;
  service_type_id: number | null;
  service_type: { id: number; service_name: string | null } | null;
  description: string;
  quantity: number | null;
  uom: string | null;
  unit_price: number | null;
  total_price: number | null;
  remarks: string | null;
  sort_order: number;
  // The live work detail, to spot lines whose work detail was cancelled or
  // changed after the quotation was written.
  work_detail: {
    id: number;
    description: string;
    quantity: number | null;
    uom: string | null;
    cancelled_at: string | null;
    deleted_at: string | null;
  } | null;
}

// One entry of the app's general service list (docking, security, ...).
export interface GeneralServiceType {
  id: number;
  service_name: string | null;
  uom: string | null;
}

// What PPIC typed into the price calculator for one line. It lives only on the
// page (so reopening a line brings the figures back); it is never saved,
// because the quotation keeps just the price.
export interface PriceHelperState {
  material: string;
  labour: string;
  // How much material and labour the work needs can differ from the line's
  // volume. "Same" follows the volume on the line; otherwise the typed amount
  // is used.
  materialSame: boolean;
  materialQty: string;
  labourSame: boolean;
  labourQty: string;
  // "30" | "40" | "60", or "custom" to use the percentage typed below it.
  markup: string;
  custom: string;
  roundTo: number;
}
