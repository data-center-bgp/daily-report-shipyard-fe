import type { BastpScopeTotal } from "./bastp.types";
import type { GeneralService } from "./generalService.types";
import type { MaterialControlWithDetails } from "./materialControl.types";
import type { ReturnTarget } from "./navigation";

export interface InvoiceWorkDetails {
  id: number;
  invoice_details_id: number;
  work_details_id: number;
  unit_price: number;
  payment_price: number;
  work_details?: {
    id: number;
    description: string;
    quantity: number;
    uom: string;
    ppic_price?: number | null;
    cancelled_at?: string | null;
    pic?: string | null;
    planned_start_date?: string | null;
    target_close_date?: string | null;
    actual_start_date?: string | null;
    actual_close_date?: string | null;
    location?: {
      id: number;
      location: string;
    };
    work_scope?: {
      id: number;
      work_scope: string;
    };
    work_order?: {
      id: number;
      shipyard_wo_number?: string | null;
      customer_wo_number?: string | null;
    };
    material_control?: MaterialControlWithDetails[];
  };
}

export type InvoiceBastp = NonNullable<Invoice["bastp"]>;

export interface Invoice {
  id: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  bastp_id: number;
  user_id: number;
  bastp_collection_date?: string | null;
  invoice_date?: string | null;
  company?: string | null;
  invoice_number?: string | null;
  faktur_number?: string | null;
  due_date?: string | null;
  delivery_date?: string | null;
  collection_date?: string | null;
  receiver_name?: string | null;
  payment_status: boolean;
  payment_date?: string | null;
  remarks?: string | null;
  total_price_before?: number;
  ppn?: number;
  ppn_applicable?: boolean;
  pph_23?: number;
  // Down payment already received; deducted in total_price_after.
  down_payment?: number;
  total_price_after?: number;
  bastp?: {
    id: number;
    number: string;
    date: string;
    status: string;
    storage_path?: string | null;
    bastp_upload_date?: string | null;
    form_penawaran_storage_path?: string | null;
    form_penawaran_uploaded_at?: string | null;
    vessel?: {
      id: number;
      name: string;
      type: string;
      company: string;
    };
    general_services?: GeneralService[];
    bastp_scope_totals?: BastpScopeTotal[];
    // Only BASTPs made without work details have rows here.
    bastp_work_orders?: Array<{
      id: number;
      deleted_at?: string | null;
      work_order?: {
        id: number;
        shipyard_wo_number?: string | null;
        customer_wo_number?: string | null;
        work_type?: string | null;
      } | null;
    }>;
  };
  profiles?: {
    id: number;
    name: string;
    email: string;
  };
  invoice_work_details?: InvoiceWorkDetails[];
  // Every BASTP the invoice covers (see utils/invoiceBastps). `bastp` above is
  // then the first BASTP with the general services, scope totals and work
  // orders of all of them.
  invoice_bastps?: Array<{
    bastp_id: number;
    bastp?: { id: number; number: string } | null;
  }> | null;
  bastps?: InvoiceBastp[];
}

/**
 * Where the invoice pages should send the user back to. The page that opens
 * an invoice (the list, a BASTP) passes this as router `state.from`, and the
 * details/edit pages hand it on, so "Back" and "after saving" end up where the
 * user started instead of on a fresh invoice list.
 */
export type InvoiceReturnTarget = ReturnTarget;

/** The invoice list's own view, kept so returning to it looks unchanged. */
export interface InvoiceListViewState {
  viewMode: "ready-bastp" | "unpaid" | "paid";
  currentPage: number;
  searchTerm: string;
}

export interface InvoiceFormData {
  bastp_id: number;
  bastp_collection_date?: string;
  invoice_date?: string;
  company?: string;
  invoice_number?: string;
  faktur_number?: string;
  due_date?: string;
  delivery_date?: string;
  collection_date?: string;
  receiver_name?: string;
  payment_status: boolean;
  payment_date?: string;
  remarks?: string;
}
