import { useState, useEffect } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import { linkedBastpWorkOrders } from "../../utils/bastpWorkOrders";
import { mergeBastps } from "../../utils/invoiceBastps";
import { useAuth } from "../../hooks/useAuth";
import type { BASTPWithDetails } from "../../types/bastp.types";
import type { Invoice, InvoiceReturnTarget } from "../../types/invoiceTypes";
import { ActivityLogService } from "../../services/activityLogService";
import {
  renumberForInvoiceDate,
  suggestInvoiceNumber,
} from "../../utils/invoiceNumbering";
import {
  formatMaterialDimensionDisplay,
  formatMaterialTotal,
} from "../../utils/materialCalculations";
import BastpPrintButton from "../bastp/BastpPrintButton";
import ScopeTotalsPricing from "./ScopeTotalsPricing";
import {
  isScopeTotalWorkType,
  scopeTotalsByScopeId,
  toScopeTotalPrice,
  type ScopeTotalPrice,
} from "../../utils/scopeTotals";
import type { GeneralServiceUom } from "../../types/generalService.types";
import {
  billableQuantity,
  formatLineQuantity,
  formatTons,
  groupServicesForInvoice,
  serviceUom,
  splitAmountByQuantity,
  type InvoiceServiceLine,
} from "../../utils/generalServices";
import {
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  FileText,
  Trash2,
  Save,
  X,
  Lock,
  ExternalLink,
  Download,
  Loader,
  Wrench,
  DollarSign,
  Ban,
  Plus,
} from "lucide-react";
import LoadingState from "../common/LoadingState";

interface WorkDetailPrice {
  work_details_id: number;
  unit_price: number;
  quantity: number;
  uom: string;
  payment_price: number;
  is_cancelled?: boolean;
}

interface GeneralServicePrice {
  // The BASTP the service belongs to; an invoice can cover several.
  bastp_id: number;
  service_type_id: number;
  // Days for day-based services, tons for ton-based ones (Fresh Water Supply)
  quantity: number;
  uom: GeneralServiceUom;
  unit_price: number;
  payment_price: number;
  remarks: string;
  // Ton-based services only: the individual deliveries this one priced line
  // covers, so the saved amount can be split back across their rows.
  rows?: { id: number; quantity: number }[];
}

const toServicePrice = (
  line: InvoiceServiceLine<any>,
  priced: boolean,
  bastpId: number,
): GeneralServicePrice => {
  const ton = serviceUom(line.service) === "ton";
  return {
    bastp_id: bastpId,
    service_type_id: line.service.service_type_id,
    quantity: line.quantity,
    uom: serviceUom(line.service),
    unit_price: priced ? line.unit_price : 0,
    payment_price: priced ? line.payment_price : 0,
    remarks: line.service.remarks || "",
    rows: ton
      ? line.rows.map((r: any) => ({ id: r.id, quantity: billableQuantity(r) }))
      : undefined,
  };
};

// Keeps only the first row per service type (guards against a pre-existing
// duplicate-rows data issue), except ton-based services, where several
// rows are separate deliveries and all of them belong on the invoice.
const dedupeServices = (services: any[]) => {
  const seen = new Set<number>();
  return services.filter((gs) => {
    if (gs.service_type?.uom === "ton") return true;
    if (seen.has(gs.service_type_id)) return false;
    seen.add(gs.service_type_id);
    return true;
  });
};

// One pricing line per scope total of the BASTP, named after the work scope of
// its work details.
const buildScopeTotalPrices = (
  bastpData:
    | Pick<BASTPWithDetails, "number" | "bastp_work_details" | "bastp_scope_totals">
    | null
    | undefined,
  priced: boolean,
): ScopeTotalPrice[] => {
  const nameByScope = new Map<number, string>();
  (bastpData?.bastp_work_details || []).forEach((bwd) => {
    const scope = bwd.work_details?.work_scope;
    if (scope) nameByScope.set(scope.id, scope.work_scope);
  });
  return [...scopeTotalsByScopeId(bastpData?.bastp_scope_totals).values()].map(
    (total) => ({
      ...toScopeTotalPrice(
        total,
        nameByScope.get(total.work_scope_id) || `Scope ${total.work_scope_id}`,
        priced,
      ),
      bastp_number: bastpData?.number,
    }),
  );
};

// What the BASTP is read with, here and for every BASTP added to the invoice.
const BASTP_SELECT = `
  *,
  vessel:vessel_id (
    id,
    name,
    type,
    company
  ),
  bastp_work_details (
    id,
    deleted_at,
    bastp_id,
    work_details_id,
    work_details:work_details_id (
      id,
      description,
      quantity,
      uom,
      ppic_price,
      cancelled_at,
      pic,
      location:location_id (
        id,
        location
      ),
      work_scope:work_scope_id (
        id,
        work_scope
      ),
      work_order:work_order_id (
        id,
        shipyard_wo_number,
        customer_wo_number,
        work_type
      ),
      material_control (
        id,
        material_id,
        calc_mode,
        length,
        width,
        thickness,
        area,
        layers,
        diameter,
        density,
        amount,
        total_amount,
        uom,
        deleted_at,
        material_list:material_id (
          id,
          material,
          specification,
          category
        )
      )
    )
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
    bastp_id,
    work_scope_id,
    quantity,
    uom,
    remarks,
    unit_price,
    payment_price,
    deleted_at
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

const loadBastp = async (id: number | string): Promise<BASTPWithDetails> => {
  const { data, error } = await supabase
    .from("bastp")
    .select(BASTP_SELECT)
    .eq("id", id)
    .is("deleted_at", null)
    .single();
  if (error) throw error;
  const loaded = data as unknown as BASTPWithDetails;

  // Soft-deleted duplicate bastp_work_details rows (from the dedupe
  // migration, or leftover on BASTPs invoiced before it ran) must be excluded:
  // otherwise the pricing table renders that work detail twice and its price
  // gets doubled in the invoice total.
  loaded.bastp_work_details = (loaded.bastp_work_details || []).filter(
    (bwd: { deleted_at: string | null }) => !bwd.deleted_at,
  );
  // Some BASTPs have leftover duplicate general_services rows for the same
  // service_type_id (pre-existing data issue) — without this, the price table
  // renders that service twice and a single price entry gets counted twice.
  if (loaded.general_services) {
    loaded.general_services = dedupeServices(loaded.general_services);
  }
  return loaded;
};

// Price rows of one BASTP. `savedLines` are the invoice's saved work detail
// lines; without them every work detail starts at zero.
const workPricesFor = (
  b: BASTPWithDetails,
  savedLines?: Array<{ work_details_id: number; unit_price: number }> | null,
): WorkDetailPrice[] =>
  (b.bastp_work_details || [])
    .filter((item) => item.work_details_id)
    .map((item) => {
      const workDetail = item.work_details;
      const quantity = workDetail?.quantity || 0;
      const is_cancelled = !!workDetail?.cancelled_at;
      // Cancelled work details are always billed at zero, even if a non-zero
      // price was saved before it was cancelled.
      const unit_price = is_cancelled
        ? 0
        : savedLines?.find((l) => l.work_details_id === item.work_details_id)
            ?.unit_price || 0;
      return {
        work_details_id: item.work_details_id,
        unit_price,
        quantity,
        uom: workDetail?.uom || "",
        payment_price: unit_price * quantity,
        is_cancelled,
      };
    });

const servicePricesFor = (
  b: BASTPWithDetails,
  priced: boolean,
): GeneralServicePrice[] =>
  groupServicesForInvoice(b.general_services || []).map((line) =>
    toServicePrice(line, priced, b.id),
  );

// What the candidate query returns for each BASTP.
interface CandidateRow {
  id: number;
  number: string;
  date: string;
  bastp_work_details: { deleted_at: string | null }[] | null;
  general_services: { id: number }[] | null;
}

// A BASTP of the same vessel that could join the invoice.
interface CandidateBastp {
  id: number;
  number: string;
  date: string;
  workDetailCount: number;
  serviceCount: number;
}

// Frees BASTPs that are no longer on an invoice: back to ready for invoice,
// with the priced amounts on their general services and scope totals cleared.
// Those amounts live on rows tied to the BASTP (not a per-invoice snapshot),
// so without the reset a BASTP that is back to READY_FOR_INVOICE would still
// show phantom charges from the invoice it left.
const releaseBastps = async (ids: number[]) => {
  if (ids.length === 0) return;
  const { error: bastpError } = await supabase
    .from("bastp")
    .update({
      is_invoiced: false,
      invoiced_date: null,
      status: "READY_FOR_INVOICE",
    })
    .in("id", ids);
  if (bastpError) throw bastpError;

  const { error: gsResetError } = await supabase
    .from("general_services")
    .update({ unit_price: 0, payment_price: 0 })
    .in("bastp_id", ids);
  if (gsResetError) throw gsResetError;

  const { error: scopeResetError } = await supabase
    .from("bastp_scope_totals")
    .update({ unit_price: 0, payment_price: 0 })
    .in("bastp_id", ids);
  if (scopeResetError) throw scopeResetError;
};

// Claims BASTPs for an invoice, conditioned on each still being
// READY_FOR_INVOICE and not yet invoiced: if two people open this page for the
// same BASTP at once, only the first update actually matches a row, so the
// second aborts instead of both succeeding and producing two invoices for one
// BASTP. If one BASTP cannot be claimed, the ones already claimed are freed.
const claimBastps = async (ids: number[]): Promise<boolean> => {
  const claimed: number[] = [];
  for (const id of ids) {
    const { data, error } = await supabase
      .from("bastp")
      .update({
        is_invoiced: true,
        invoiced_date: new Date().toISOString(),
        status: "INVOICED",
      })
      .eq("id", id)
      .eq("status", "READY_FOR_INVOICE")
      .eq("is_invoiced", false)
      .select("id")
      .maybeSingle();
    if (error || !data) {
      if (claimed.length > 0) {
        await supabase
          .from("bastp")
          .update({
            is_invoiced: false,
            invoiced_date: null,
            status: "READY_FOR_INVOICE",
          })
          .in("id", claimed);
      }
      if (error) throw error;
      return false;
    }
    claimed.push(id);
  }
  return true;
};

export default function ManageInvoice() {
  const { bastpId, invoiceId } = useParams<{
    bastpId?: string;
    invoiceId?: string;
  }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { profile, isReadOnly, canAccess } = useAuth();

  const isEditMode = !!invoiceId;
  const isCreateMode = !!bastpId;

  // Where the user opened this page from (invoice list with its tab/page, or a
  // BASTP). Passed on to the details page so its Back button still returns
  // there after saving.
  const from = (location.state as { from?: InvoiceReturnTarget } | null)?.from;
  // Back/Cancel: editing goes back to that invoice's details; creating has no
  // details page yet, so it goes back to where "Create Invoice" was clicked.
  const goBack = () =>
    isEditMode && invoiceId
      ? navigate(`/invoices/${invoiceId}`, { state: { from } })
      : navigate(from?.path ?? "/invoices", { state: from?.state });
  // FEATURE_ACCESS.invoices = MASTER/FINANCE/MANAGER, but MANAGER is
  // read-only everywhere — this page previously had no permission check at
  // all, so a MANAGER (or anyone who knew a bastp/invoice id) could hit this
  // route directly and write.
  const canWrite = canAccess("invoices") && !isReadOnly;

  // Every BASTP on the invoice, the first one first (it is also the invoice's
  // own bastp_id). One invoice can cover several BASTPs of the same vessel.
  const [includedBastps, setIncludedBastps] = useState<BASTPWithDetails[]>([]);
  const bastp = includedBastps[0] ?? null;
  const mergedBastp = includedBastps.length ? mergeBastps(includedBastps) : null;
  const allWorkItems = includedBastps.flatMap((b) => b.bastp_work_details || []);
  // The BASTPs already saved on the invoice (edit mode), to see on save which
  // were added and which were taken off.
  const [savedBastpIds, setSavedBastpIds] = useState<number[]>([]);
  const [candidates, setCandidates] = useState<CandidateBastp[]>([]);
  const [candidateId, setCandidateId] = useState("");
  const [addingBastp, setAddingBastp] = useState(false);
  const [existingInvoice, setExistingInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Document viewer states
  const [viewingDocument, setViewingDocument] = useState(false);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [currentStoragePath, setCurrentStoragePath] = useState<string | null>(
    null,
  );
  const [currentDocumentLabel, setCurrentDocumentLabel] =
    useState<string>("BASTP Document");

  // Form state
  const [formData, setFormData] = useState({
    bastp_collection_date: "",
    // New invoices start on today's date (local, not UTC, so it doesn't show
    // yesterday early in the morning); edit mode overwrites this on load.
    invoice_date: new Date().toLocaleDateString("en-CA"),
    company: "",
    invoice_number: "",
    faktur_number: "",
    due_date: "",
    delivery_date: "",
    collection_date: "",
    receiver_name: "",
    payment_status: false,
    payment_date: "",
    remarks: "",
    ppn_applicable: true,
    // Down payment as typed (digits only); "" means none.
    down_payment: "",
  });

  const [workDetailPrices, setWorkDetailPrices] = useState<WorkDetailPrice[]>(
    [],
  );

  const [generalServicePrices, setGeneralServicePrices] = useState<
    GeneralServicePrice[]
  >([]);

  // Work scopes PPIC billed as one total (New Building). Their work details
  // carry no price of their own.
  const [scopeTotalPrices, setScopeTotalPrices] = useState<ScopeTotalPrice[]>(
    [],
  );
  // "BASTP:scope" keys: the same scope on two BASTPs is billed separately.
  const billedScopeKeys = new Set(
    scopeTotalPrices.map((s) => `${s.bastp_id}:${s.work_scope_id}`),
  );

  // Once an invoice is marked paid, pricing shouldn't silently drift away
  // from the amount actually collected. Keyed off the live checkbox (not the
  // originally-loaded value) so unchecking "Mark as Paid" first — to
  // correct a mistake — deliberately unlocks pricing again.
  const pricingLocked = isEditMode && formData.payment_status;
  // Submitting should only be blocked when re-saving an invoice that was
  // ALREADY paid when the page loaded (guards against silently re-pricing a
  // settled invoice). Gating this on the live checkbox instead — as
  // pricingLocked does — made the unpaid -> paid transition itself
  // unsavable, since checking the box disabled Save before it could persist.
  const wasPaidOnLoad = isEditMode && existingInvoice?.payment_status === true;
  const blockResubmitAsPaid = wasPaidOnLoad && formData.payment_status;

  useEffect(() => {
    if (isEditMode && invoiceId) {
      fetchExistingInvoice();
    } else if (isCreateMode && bastpId) {
      fetchBASTPreferenceDetails();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bastpId, invoiceId]);

  // Auto-generate the invoice number from the Invoice Date (falls back to
  // today if it is cleared), same convention as the Work Order number —
  // locked/read-only in create mode (see the input below); edit mode leaves it
  // manually editable, pre-filled from the loaded row and re-dated by
  // handleInvoiceDateChange.
  useEffect(() => {
    if (!isCreateMode) return;

    const effectiveDate =
      formData.invoice_date || new Date().toLocaleDateString("en-CA");

    let cancelled = false;
    suggestInvoiceNumber(effectiveDate)
      .then((number) => {
        if (!cancelled) {
          setFormData((prev) => ({ ...prev, invoice_number: number }));
        }
      })
      .catch((err) => {
        console.error("Error suggesting invoice number:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [isCreateMode, formData.invoice_date]);

  // Editing an existing invoice's date moves its number to the new month (and
  // year) too. Only runs on a real edit of the field, never when the saved
  // invoice loads, so opening an invoice never rewrites its number.
  const handleInvoiceDateChange = async (value: string) => {
    setFormData((prev) => ({ ...prev, invoice_date: value }));
    if (!isEditMode || !value) return;

    try {
      const next = await renumberForInvoiceDate(
        formData.invoice_number,
        value,
        existingInvoice?.invoice_number,
      );
      if (next) {
        setFormData((prev) => ({ ...prev, invoice_number: next }));
      }
    } catch (err) {
      console.error("Error renumbering invoice for the new date:", err);
    }
  };

  // Fetch existing invoice for edit mode
  const fetchExistingInvoice = async () => {
    if (!invoiceId) return;

    try {
      setLoading(true);
      setError(null);

      const { data, error: fetchError } = await supabase
        .from("invoice_details")
        .select(
          `
          *,
          invoice_bastps (
            id,
            bastp_id
          ),
          invoice_work_details (
            id,
            work_details_id,
            payment_price,
            unit_price,
            work_details:work_details_id (
              id,
              description,
              quantity,
              uom,
              location:location_id (
                id,
                location
              ),
              work_scope:work_scope_id (
                id,
                work_scope
              )
            )
          )
        `,
        )
        .eq("id", invoiceId)
        .is("deleted_at", null)
        .single();

      if (fetchError) throw fetchError;

      // An invoice can cover several BASTPs: its own first one (bastp_id),
      // then the rest of the link table.
      const linkedIds: number[] = (data.invoice_bastps || []).map(
        (link: { bastp_id: number }) => link.bastp_id,
      );
      const bastpIds: number[] = [
        data.bastp_id,
        ...linkedIds.filter((id) => id !== data.bastp_id),
      ];
      const loaded = await Promise.all(bastpIds.map((id) => loadBastp(id)));

      setExistingInvoice(data);
      setIncludedBastps(loaded);
      setSavedBastpIds(bastpIds);

      // Populate form data
      setFormData({
        bastp_collection_date: data.bastp_collection_date || "",
        // Invoices made before invoice_date existed printed their creation
        // date, so show that here rather than a blank field.
        invoice_date:
          data.invoice_date ||
          (data.created_at
            ? new Date(data.created_at).toLocaleDateString("en-CA")
            : ""),
        company: data.company || "",
        invoice_number: data.invoice_number || "",
        faktur_number: data.faktur_number || "",
        due_date: data.due_date || "",
        delivery_date: data.delivery_date || "",
        collection_date: data.collection_date || "",
        receiver_name: data.receiver_name || "",
        payment_status: data.payment_status,
        payment_date: data.payment_date || "",
        remarks: data.remarks || "",
        ppn_applicable: data.ppn_applicable ?? true,
        down_payment:
          Number(data.down_payment) > 0 ? String(Number(data.down_payment)) : "",
      });

      // Prices of every BASTP on the invoice
      setWorkDetailPrices(
        loaded.flatMap((b) => workPricesFor(b, data.invoice_work_details)),
      );
      setGeneralServicePrices(loaded.flatMap((b) => servicePricesFor(b, true)));
      setScopeTotalPrices(
        loaded.flatMap((b) => buildScopeTotalPrices(b, true)),
      );
    } catch (err) {
      console.error("Error fetching invoice:", err);
      setError(err instanceof Error ? err.message : "Failed to load invoice");
    } finally {
      setLoading(false);
    }
  };

  // Fetch BASTP for create mode
  const fetchBASTPreferenceDetails = async () => {
    if (!bastpId) return;

    try {
      setLoading(true);
      setError(null);

      const data = await loadBastp(bastpId);

      // Check if already invoiced
      if (data.is_invoiced) {
        setError("This BASTP has already been invoiced");
        setLoading(false);
        return;
      }

      if (data.status !== "READY_FOR_INVOICE") {
        setError("This BASTP is not ready for invoicing");
        setLoading(false);
        return;
      }

      setIncludedBastps([data]);
      // A general-services-only BASTP is invoiced from its services alone.
      if (
        (!data.bastp_work_details || data.bastp_work_details.length === 0) &&
        (!data.general_services || data.general_services.length === 0)
      ) {
        setError("This BASTP has no work details or general services to invoice");
        setLoading(false);
        return;
      }

      // Every price starts at 0
      setWorkDetailPrices(workPricesFor(data));
      setGeneralServicePrices(servicePricesFor(data, false));
      setScopeTotalPrices(buildScopeTotalPrices(data, false));

      // Pre-fill some fields from BASTP
      setFormData((prev) => ({
        ...prev,
        company: data.vessel?.company || "",
        // Defaults from the BASTP's approval (READY_FOR_INVOICE) date instead
        // of requiring manual entry — still editable below if it needs
        // correcting. Older BASTPs promoted before this field existed have
        // no recorded date, so it falls back to manual entry as before.
        bastp_collection_date: data.ready_for_invoice_date
          ? data.ready_for_invoice_date.split("T")[0]
          : prev.bastp_collection_date,
      }));
    } catch (err) {
      console.error("Error fetching BASTP:", err);
      setError(err instanceof Error ? err.message : "Failed to load BASTP");
    } finally {
      setLoading(false);
    }
  };

  const handleUnitPriceChange = (work_details_id: number, value: string) => {
    const numericValue = value.replace(/\D/g, "");
    const unit_price = numericValue === "" ? 0 : parseInt(numericValue, 10);

    setWorkDetailPrices((prev) =>
      prev.map((item) =>
        item.work_details_id === work_details_id
          ? {
              ...item,
              unit_price: unit_price,
              payment_price: unit_price * item.quantity,
            }
          : item,
      ),
    );

    if (error && error.includes("work detail price")) {
      setError(null);
    }
  };

  const handleServiceUnitPriceChange = (
    bastpOfService: number,
    service_type_id: number,
    value: string,
  ) => {
    const numericValue = value.replace(/\D/g, "");
    const unit_price = numericValue === "" ? 0 : parseInt(numericValue, 10);

    setGeneralServicePrices((prev) =>
      prev.map((item) =>
        item.bastp_id === bastpOfService &&
        item.service_type_id === service_type_id
          ? {
              ...item,
              unit_price: unit_price,
              payment_price: Math.round(unit_price * item.quantity),
            }
          : item,
      ),
    );

    if (error && error.includes("service price")) {
      setError(null);
    }
  };

  // Writes the priced amounts back onto the BASTP's general_services rows —
  // batched instead of a sequential loop, so a mid-loop failure can't leave
  // some services priced from this save and others still stale. A ton-based
  // line (all Fresh Water deliveries) is priced once, then split across its
  // delivery rows by tons, so the rows still add up to the invoice line.
  const saveServicePrices = async () => {
    const updates = generalServicePrices.flatMap((service) => {
      if (service.rows) {
        return splitAmountByQuantity(service.unit_price, service.rows).map(
          (row) =>
            supabase
              .from("general_services")
              .update({
                unit_price: service.unit_price,
                payment_price: row.payment_price,
              })
              .eq("id", row.id),
        );
      }
      return [
        supabase
          .from("general_services")
          .update({
            unit_price: service.unit_price,
            payment_price: service.payment_price,
          })
          .eq("bastp_id", service.bastp_id)
          .eq("service_type_id", service.service_type_id),
      ];
    });
    const results = await Promise.all(updates);
    const updateError = results.find((r) => r.error)?.error;
    if (updateError) throw updateError;
  };

  const handleScopeTotalPriceChange = (
    lineId: number,
    next: ScopeTotalPrice,
  ) => {
    setScopeTotalPrices((prev) =>
      prev.map((item) => (item.id === lineId ? next : item)),
    );
    if (error && error.includes("billed as one total")) {
      setError(null);
    }
  };

  // Writes the priced amounts back onto the BASTP's scope totals, like the
  // general services above. The amount is stored as typed, so a whole-rupiah
  // total is never rounded through the per-unit price.
  const saveScopeTotalPrices = async () => {
    const results = await Promise.all(
      scopeTotalPrices.map((line) =>
        supabase
          .from("bastp_scope_totals")
          .update({
            unit_price: line.unit_price,
            payment_price: line.payment_price,
            updated_at: new Date().toISOString(),
          })
          .eq("id", line.id),
      ),
    );
    const updateError = results.find((r) => r.error)?.error;
    if (updateError) throw updateError;
  };

  // Work details of a scope billed as one total that still carry a price.
  // Billing both would count the same work twice.
  const doubleBilledScopes = scopeTotalPrices
    .filter((scope) => scope.payment_price > 0)
    .map((scope) => ({
      scope,
      // Only the work details of the BASTP the scope total belongs to.
      count: (
        includedBastps.find((b) => b.id === scope.bastp_id)
          ?.bastp_work_details || []
      ).filter(
        (item) =>
          isScopeTotalWorkType(item.work_details?.work_order?.work_type) &&
          item.work_details?.work_scope?.id === scope.work_scope_id &&
          (workDetailPrices.find(
            (p) => p.work_details_id === item.work_details_id,
          )?.unit_price ?? 0) > 0,
      ).length,
    }))
    .filter((entry) => entry.count > 0);

  const calculateTotalAmount = () => {
    const workTotal = workDetailPrices.reduce(
      (sum, item) => sum + item.payment_price,
      0,
    );
    const serviceTotal = generalServicePrices.reduce(
      (sum, item) => sum + item.payment_price,
      0,
    );
    const scopeTotal = scopeTotalPrices.reduce(
      (sum, item) => sum + item.payment_price,
      0,
    );
    return workTotal + serviceTotal + scopeTotal;
  };

  const calculateTotalPriceBefore = () => {
    return calculateTotalAmount();
  };

  const calculatePPN = () => {
    // PPN is optional per invoice (unlike PPh 23, which always applies) —
    // unchecking "Apply PPN" zeroes it out entirely.
    if (!formData.ppn_applicable) return 0;
    // Rounded so the persisted total always reconciles with the displayed
    // figures — unrounded floats here would let fractional Rupiah drift into
    // the DB while the UI (minimumFractionDigits: 0) hides it.
    return Math.round(calculateTotalPriceBefore() * 0.11); // 11% PPN
  };

  const calculatePPH23 = () => {
    return Math.round(calculateTotalPriceBefore() * 0.02); // 2% PPh 23
  };

  // The DP is deducted after tax is worked out: PPN and PPh 23 stay on the
  // full subtotal, as on Finance's invoices.
  const calculateDownPayment = () => Number(formData.down_payment) || 0;

  const calculateSubtotalAfterDownPayment = () =>
    calculateTotalPriceBefore() - calculateDownPayment();

  const calculateTotalPriceAfter = () => {
    return (
      calculateSubtotalAfterDownPayment() + calculatePPN() - calculatePPH23()
    );
  };

  // Down payments are for New Building invoices only. An invoice that already
  // carries one keeps the field, so it can still be corrected or cleared.
  const isNewBuildingInvoice = allWorkItems.some((bwd) =>
    isScopeTotalWorkType(bwd.work_details?.work_order?.work_type),
  );
  const showDownPayment = isNewBuildingInvoice || calculateDownPayment() > 0;

  // BASTPs of the same vessel that could join this invoice: ready for invoice
  // and not on another invoice, plus any BASTP taken off this invoice during
  // this edit (it is only freed once the invoice is saved).
  const includedKey = includedBastps.map((b) => b.id).join(",");
  const savedKey = savedBastpIds.join(",");
  const vesselId = bastp?.vessel_id;
  useEffect(() => {
    if (!vesselId) return;
    let cancelled = false;
    const included = new Set(includedKey.split(",").filter(Boolean).map(Number));
    const toCandidate = (b: CandidateRow): CandidateBastp => ({
      id: b.id,
      number: b.number,
      date: b.date,
      workDetailCount: (b.bastp_work_details || []).filter(
        (l) => !l.deleted_at,
      ).length,
      serviceCount: (b.general_services || []).length,
    });
    const fields =
      "id, number, date, bastp_work_details ( id, deleted_at ), general_services ( id )";
    (async () => {
      const [ready, taken] = await Promise.all([
        supabase
          .from("bastp")
          .select(fields)
          .eq("vessel_id", vesselId)
          .eq("status", "READY_FOR_INVOICE")
          .eq("is_invoiced", false)
          .is("deleted_at", null)
          .order("date", { ascending: true }),
        savedKey
          ? supabase
              .from("bastp")
              .select(fields)
              .in("id", savedKey.split(",").map(Number))
              .is("deleted_at", null)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (cancelled || ready.error || taken.error) return;
      const byId = new Map<number, CandidateBastp>();
      const rows = [...(ready.data || []), ...(taken.data || [])] as CandidateRow[];
      rows
        .filter((b) => !included.has(b.id))
        .map(toCandidate)
        // A BASTP with nothing to bill cannot join an invoice.
        .filter((cand) => cand.workDetailCount + cand.serviceCount > 0)
        .forEach((cand) => byId.set(cand.id, cand));
      setCandidates([...byId.values()].sort((a, b) => a.date.localeCompare(b.date)));
    })();
    return () => {
      cancelled = true;
    };
  }, [vesselId, includedKey, savedKey]);

  const addBastp = async () => {
    const id = Number(candidateId);
    if (!id || !bastp) return;
    try {
      setAddingBastp(true);
      setError(null);
      const loaded = await loadBastp(id);
      // A BASTP taken off this invoice earlier in this edit is still on it in
      // the database, so it is not "ready for invoice" until the save.
      const wasSaved = savedBastpIds.includes(id);
      if (
        !wasSaved &&
        (loaded.is_invoiced || loaded.status !== "READY_FOR_INVOICE")
      ) {
        setError(`BASTP ${loaded.number} is no longer ready for invoice.`);
        return;
      }
      if (loaded.vessel_id !== bastp.vessel_id) {
        setError("An invoice can only cover BASTPs of the same vessel.");
        return;
      }
      setIncludedBastps((prev) => [...prev, loaded]);
      setWorkDetailPrices((prev) => [
        ...prev,
        ...workPricesFor(
          loaded,
          wasSaved ? existingInvoice?.invoice_work_details : undefined,
        ),
      ]);
      setGeneralServicePrices((prev) => [
        ...prev,
        ...servicePricesFor(loaded, wasSaved),
      ]);
      setScopeTotalPrices((prev) => [
        ...prev,
        ...buildScopeTotalPrices(loaded, wasSaved),
      ]);
      setCandidateId("");
    } catch (err) {
      console.error("Error adding BASTP:", err);
      setError(err instanceof Error ? err.message : "Failed to add BASTP");
    } finally {
      setAddingBastp(false);
    }
  };

  const removeBastp = (id: number) => {
    if (includedBastps.length <= 1) return;
    const target = includedBastps.find((b) => b.id === id);
    if (!target) return;
    const workDetailIds = new Set(
      (target.bastp_work_details || []).map((item) => item.work_details_id),
    );
    setIncludedBastps((prev) => prev.filter((b) => b.id !== id));
    setWorkDetailPrices((prev) =>
      prev.filter((p) => !workDetailIds.has(p.work_details_id)),
    );
    setGeneralServicePrices((prev) => prev.filter((p) => p.bastp_id !== id));
    setScopeTotalPrices((prev) => prev.filter((p) => p.bastp_id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!canWrite) {
      setError("You don't have permission to save invoices.");
      return;
    }

    if (!profile) {
      setError("User not authenticated");
      return;
    }

    if (blockResubmitAsPaid) {
      setError(
        "This invoice is marked as paid — pricing is locked. Uncheck \"Mark as Paid\" to make changes.",
      );
      return;
    }

    // Validate that at least one work detail has a unit price
    const hasWorkPrice = workDetailPrices.some((item) => item.unit_price > 0);
    const hasServicePrice = generalServicePrices.some(
      (item) => item.unit_price > 0,
    );
    const hasScopePrice = scopeTotalPrices.some(
      (item) => item.payment_price > 0,
    );

    if (!hasWorkPrice && !hasServicePrice && !hasScopePrice) {
      setError(
        "Please set at least one work detail price, general service price or scope total price",
      );
      return;
    }

    if (doubleBilledScopes.length > 0) {
      const first = doubleBilledScopes[0];
      setError(
        `${first.scope.name} is billed as one total, so its work details must not carry a price too. Clear the price of ${first.count} work detail${first.count === 1 ? "" : "s"} in that scope.`,
      );
      return;
    }

    // Calculate totals
    const total_price_before = calculateTotalPriceBefore();
    const ppn = calculatePPN();
    const pph_23 = calculatePPH23();
    const down_payment = calculateDownPayment();
    const total_price_after = calculateTotalPriceAfter();

    if (down_payment > 0 && total_price_after < 0) {
      setError(
        "The down payment is more than the invoice amount after tax. Check the down payment.",
      );
      return;
    }

    try {
      setSaving(true);
      setError(null);

      // Two saved invoices sharing a number would be confusing for finance
      // reconciliation — blank numbers stay allowed (existing "Draft
      // Invoice" convention on the details/print pages).
      if (formData.invoice_number) {
        let dupQuery = supabase
          .from("invoice_details")
          .select("id")
          .eq("invoice_number", formData.invoice_number)
          .is("deleted_at", null);
        if (isEditMode && invoiceId) {
          dupQuery = dupQuery.neq("id", invoiceId);
        }
        const { data: duplicates, error: dupError } = await dupQuery.limit(1);
        if (dupError) throw dupError;
        if (duplicates && duplicates.length > 0) {
          setError(
            `Invoice number "${formData.invoice_number}" is already used by another invoice.`,
          );
          setSaving(false);
          return;
        }
      }

      if (isEditMode && invoiceId) {
        // UPDATE EXISTING INVOICE
        // BASTPs added to or taken off the invoice since it was loaded. The
        // added ones are claimed first, so nothing else is written if one of
        // them was invoiced by someone else in the meantime.
        const currentIds = includedBastps.map((b) => b.id);
        const addedIds = currentIds.filter((id) => !savedBastpIds.includes(id));
        const removedIds = savedBastpIds.filter((id) => !currentIds.includes(id));
        if (addedIds.length > 0 && !(await claimBastps(addedIds))) {
          setError(
            "A BASTP you added is no longer ready for invoice: it was invoiced by someone else just now, or it was reopened for editing. Please refresh and try again.",
          );
          setSaving(false);
          return;
        }

        const { error: invoiceError } = await supabase
          .from("invoice_details")
          .update({
            // The invoice's first BASTP; moves on if the old first was removed.
            bastp_id: currentIds[0],
            bastp_collection_date: formData.bastp_collection_date || null,
            invoice_date: formData.invoice_date || null,
            company: formData.company || null,
            invoice_number: formData.invoice_number || null,
            faktur_number: formData.faktur_number || null,
            due_date: formData.due_date || null,
            delivery_date: formData.delivery_date || null,
            collection_date: formData.collection_date || null,
            receiver_name: formData.receiver_name || null,
            payment_status: formData.payment_status,
            payment_date: formData.payment_date || null,
            remarks: formData.remarks || null,
            total_price_before: total_price_before,
            ppn: ppn,
            ppn_applicable: formData.ppn_applicable,
            pph_23: pph_23,
            down_payment: down_payment,
            total_price_after: total_price_after,
            updated_at: new Date().toISOString(),
          })
          .eq("id", invoiceId);

        if (invoiceError) throw invoiceError;

        if (removedIds.length > 0) {
          const { error: unlinkError } = await supabase
            .from("invoice_bastps")
            .delete()
            .eq("invoice_id", invoiceId)
            .in("bastp_id", removedIds);
          if (unlinkError) throw unlinkError;
          await releaseBastps(removedIds);
        }
        if (addedIds.length > 0) {
          const { error: linkError } = await supabase
            .from("invoice_bastps")
            .insert(
              addedIds.map((id) => ({
                invoice_id: Number(invoiceId),
                bastp_id: id,
              })),
            );
          if (linkError) throw linkError;
        }

        // Delete existing work details
        const { error: deleteError } = await supabase
          .from("invoice_work_details")
          .delete()
          .eq("invoice_details_id", invoiceId);

        if (deleteError) throw deleteError;

        // Insert work details
        const workDetailsToInsert = workDetailPrices
          // Cancelled items are always included (at zero price) so there's a
          // visible record on the invoice; everything else still needs a
          // real price to be worth a line item.
          .filter((item) => item.unit_price > 0 || item.is_cancelled)
          .map((item) => ({
            invoice_details_id: Number(invoiceId),
            work_details_id: item.work_details_id,
            unit_price: item.unit_price,
            payment_price: item.payment_price,
          }));

        if (workDetailsToInsert.length > 0) {
          const { error: insertError } = await supabase
            .from("invoice_work_details")
            .insert(workDetailsToInsert);

          if (insertError) throw insertError;
        }

        // Update general services in BASTP — batched instead of a
        // sequential per-row loop, so a mid-loop failure can't leave some
        // services priced from this save and others still stale.
        await saveServicePrices();
        await saveScopeTotalPrices();

        // Log the activity for update
        await ActivityLogService.logActivity({
          action: "update",
          tableName: "invoice_details",
          recordId: Number(invoiceId),
          oldData: existingInvoice || undefined,
          newData: formData,
          description: `Updated invoice ${formData.invoice_number}`,
        });

        setSuccess("Invoice updated successfully!");
        setTimeout(
          () =>
            navigate(`/invoices/${invoiceId}`, {
              replace: true,
              state: { from },
            }),
          1500,
        );
      } else if (isCreateMode && bastp) {
        // CREATE NEW INVOICE
        // Claim every BASTP before creating the invoice row (see claimBastps).
        const bastpIds = includedBastps.map((b) => b.id);
        if (!(await claimBastps(bastpIds))) {
          setError(
            "A BASTP is no longer ready for invoice: it was invoiced by someone else just now, or it was reopened for editing. Please refresh and check the BASTP and Invoices lists.",
          );
          setSaving(false);
          return;
        }

        const { data: invoiceData, error: invoiceError } = await supabase
          .from("invoice_details")
          .insert({
            bastp_id: bastpIds[0],
            user_id: profile.id,
            bastp_collection_date: formData.bastp_collection_date || null,
            invoice_date: formData.invoice_date || null,
            company: formData.company || null,
            invoice_number: formData.invoice_number || null,
            faktur_number: formData.faktur_number || null,
            due_date: formData.due_date || null,
            delivery_date: formData.delivery_date || null,
            collection_date: formData.collection_date || null,
            receiver_name: formData.receiver_name || null,
            payment_status: formData.payment_status,
            payment_date: formData.payment_date || null,
            remarks: formData.remarks || null,
            total_price_before: total_price_before,
            ppn: ppn,
            ppn_applicable: formData.ppn_applicable,
            pph_23: pph_23,
            down_payment: down_payment,
            total_price_after: total_price_after,
          })
          .select()
          .single();

        if (invoiceError) throw invoiceError;

        const { error: linkError } = await supabase
          .from("invoice_bastps")
          .insert(
            bastpIds.map((id) => ({ invoice_id: invoiceData.id, bastp_id: id })),
          );
        if (linkError) throw linkError;

        // Insert work details
        const workDetailsToInsert = workDetailPrices
          // Cancelled items are always included (at zero price) so there's a
          // visible record on the invoice; everything else still needs a
          // real price to be worth a line item.
          .filter((item) => item.unit_price > 0 || item.is_cancelled)
          .map((item) => ({
            invoice_details_id: invoiceData.id,
            work_details_id: item.work_details_id,
            unit_price: item.unit_price,
            payment_price: item.payment_price,
          }));

        if (workDetailsToInsert.length > 0) {
          const { error: detailsError } = await supabase
            .from("invoice_work_details")
            .insert(workDetailsToInsert);

          if (detailsError) throw detailsError;
        }

        // Update general services in BASTP — batched (see the edit branch
        // above for why a sequential loop isn't used here).
        await saveServicePrices();
        await saveScopeTotalPrices();

        // Log the activity for create
        await ActivityLogService.logActivity({
          action: "create",
          tableName: "invoice_details",
          recordId: invoiceData.id,
          newData: invoiceData,
          description: `Created invoice ${invoiceData.invoice_number}`,
        });

        setSuccess("Invoice created successfully!");
        setTimeout(
          () =>
            navigate(`/invoices/${invoiceData.id}`, {
              replace: true,
              state: { from },
            }),
          1500,
        );
      }
    } catch (err) {
      console.error("Error saving invoice:", err);
      setError(err instanceof Error ? err.message : "Failed to save invoice");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!existingInvoice || !invoiceId) return;

    if (!canWrite) {
      setError("You don't have permission to delete invoices.");
      return;
    }

    if (existingInvoice.payment_status) {
      const confirmedPaid = window.confirm(
        "⚠️ This invoice is marked as PAID. Deleting it removes the payment record entirely and cannot be undone. Are you absolutely sure?",
      );
      if (!confirmedPaid) return;
    }

    const confirmed = window.confirm(
      "Are you sure you want to delete this invoice? This action cannot be undone.",
    );

    if (!confirmed) return;

    try {
      setSaving(true);
      setError(null);

      // Soft delete invoice
      const { error: deleteError } = await supabase
        .from("invoice_details")
        .update({
          deleted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", invoiceId);

      if (deleteError) throw deleteError;

      // Free every BASTP on the invoice: back to ready for invoice, with
      // their priced amounts cleared (see releaseBastps), and unlink them.
      const bastpIdsToFree = savedBastpIds.length
        ? savedBastpIds
        : existingInvoice.bastp_id
          ? [existingInvoice.bastp_id]
          : [];
      await releaseBastps(bastpIdsToFree);
      const { error: unlinkError } = await supabase
        .from("invoice_bastps")
        .delete()
        .eq("invoice_id", invoiceId);
      if (unlinkError) throw unlinkError;

      // Log the activity for delete
      await ActivityLogService.logActivity({
        action: "delete",
        tableName: "invoice_details",
        recordId: Number(invoiceId),
        oldData: existingInvoice || undefined,
        description: `Deleted invoice ${existingInvoice?.invoice_number || invoiceId}`,
      });

      // The details page is gone now, so go straight back to where the user
      // started (the list on the same tab/page, or the BASTP).
      navigate(from?.path ?? "/invoices", {
        state: {
          ...(from?.state as object | undefined),
          successMessage: "Invoice deleted successfully",
        },
      });
    } catch (err) {
      console.error("Error deleting invoice:", err);
      setError(err instanceof Error ? err.message : "Failed to delete invoice");
    } finally {
      setSaving(false);
    }
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      minimumFractionDigits: 0,
    }).format(amount);
  };

  // View document with modal — reused for both the BASTP's own uploaded
  // document and its Form Penawaran, which live in the same storage bucket.
  const handleViewDocument = async (
    storagePath: string | null | undefined,
    documentLabel: string = "BASTP Document",
  ) => {
    if (!storagePath) {
      setError("No document available");
      return;
    }

    try {
      setViewingDocument(true);

      const { data, error: signedUrlError } = await supabase.storage
        .from("bastp")
        .createSignedUrl(storagePath, 300);

      if (signedUrlError) throw signedUrlError;

      setCurrentStoragePath(storagePath);
      setCurrentDocumentLabel(documentLabel);
      setDocumentUrl(data.signedUrl);
      setShowDocumentModal(true);
    } catch (err) {
      console.error("Error accessing document:", err);
      setError("Failed to access document");
    } finally {
      setViewingDocument(false);
    }
  };

  const handleCloseModal = () => {
    setShowDocumentModal(false);
    setDocumentUrl(null);
    setCurrentStoragePath(null);
    setCurrentDocumentLabel("BASTP Document");
  };

  const getFileType = (storagePath: string | null | undefined) => {
    if (!storagePath) return "unknown";
    const extension = storagePath.split(".").pop()?.toLowerCase();
    if (["pdf"].includes(extension || "")) return "pdf";
    if (["jpg", "jpeg", "png", "gif"].includes(extension || "")) return "image";
    return "unknown";
  };

  if (loading) {
    return (
      <LoadingState
        label={`Loading ${isEditMode ? "invoice" : "BASTP"} details...`}
      />
    );
  }

  if (!canWrite) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-6 flex items-start gap-3">
          <Lock className="w-6 h-6 text-yellow-600 flex-shrink-0" />
          <div>
            <p className="text-yellow-900 font-medium">
              You don't have permission to {isEditMode ? "edit" : "create"}{" "}
              invoices.
            </p>
            <p className="text-sm text-yellow-700 mt-1">
              {isReadOnly
                ? "Your role has view-only access to invoices."
                : "Your role doesn't have access to invoices."}
            </p>
          </div>
        </div>
        <button
          onClick={goBack}
          className="mt-4 flex items-center gap-2 text-blue-600 hover:text-blue-800"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Invoices
        </button>
      </div>
    );
  }

  if (error && !bastp) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <div className="bg-red-50 border border-red-200 rounded-lg p-6">
          <h3 className="text-red-800 font-medium text-lg">Error</h3>
          <p className="text-red-600 mt-2">{error}</p>
          <button
            onClick={goBack}
            className="mt-4 bg-red-600 text-white px-4 py-2 rounded-lg hover:bg-red-700"
          >
            Back to Invoices
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="mb-6">
        <button
          onClick={goBack}
          className="text-blue-600 hover:text-blue-800 mb-4 flex items-center gap-2"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Invoices
        </button>
        <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">
          {isEditMode ? "Edit Invoice" : "Create Invoice"}
        </h1>
        <p className="text-gray-600 mt-2">
          {isEditMode
            ? `Update invoice details for ${
                existingInvoice?.invoice_number || "invoice"
              }`
            : `Create invoice from BASTP: ${bastp?.number}${
                includedBastps.length > 1
                  ? ` and ${includedBastps.length - 1} more`
                  : ""
              }`}
        </p>
      </div>

      {/* Messages */}
      {error && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="flex items-center">
            <AlertTriangle className="w-5 h-5 text-red-600 mr-2" />
            <p className="text-red-700">{error}</p>
          </div>
        </div>
      )}

      {success && (
        <div className="mb-6 bg-green-50 border border-green-200 rounded-lg p-4">
          <div className="flex items-center">
            <CheckCircle2 className="w-5 h-5 text-green-600 mr-2" />
            <p className="text-green-700 font-medium">{success}</p>
          </div>
        </div>
      )}

      {/* BASTP Info Card */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-6 mb-6">
        <div className="flex items-start justify-between mb-4">
          <h2 className="text-lg font-semibold text-blue-900">
            BASTP Information
          </h2>
          <div className="flex gap-2">
            {bastp?.id && (
              <button
                type="button"
                onClick={() => navigate(`/bastp/${bastp.id}`)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 transition-colors text-sm font-medium"
              >
                <ExternalLink className="w-4 h-4" /> View Full BASTP
              </button>
            )}
            {bastp?.id && (
              <BastpPrintButton
                bastpId={bastp.id}
                label="Print BASTP"
                className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-blue-300 text-blue-700 rounded-lg hover:bg-blue-100 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              />
            )}
            {bastp?.storage_path && (
              <button
                type="button"
                onClick={() =>
                  handleViewDocument(bastp.storage_path, "BASTP Document")
                }
                disabled={viewingDocument}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <FileText className="w-4 h-4" /> View BASTP Document
              </button>
            )}
            {bastp?.form_penawaran_storage_path && (
              <button
                type="button"
                onClick={() =>
                  handleViewDocument(
                    bastp.form_penawaran_storage_path,
                    "Form Penawaran",
                  )
                }
                disabled={viewingDocument}
                className="inline-flex items-center gap-2 px-4 py-2 bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <FileText className="w-4 h-4" /> View Form Penawaran
              </button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <p className="text-sm text-blue-600">BASTP Number</p>
            <p className="font-medium text-blue-900">{bastp?.number}</p>
          </div>
          <div>
            <p className="text-sm text-blue-600">Vessel</p>
            <p className="font-medium text-blue-900">{bastp?.vessel?.name}</p>
            <p className="text-xs text-blue-700">{bastp?.vessel?.company}</p>
          </div>
          {linkedBastpWorkOrders(mergedBastp).length > 0 && (
            <div>
              <p className="text-sm text-blue-600">Work Order</p>
              {linkedBastpWorkOrders(mergedBastp).map((wo) => (
                <p key={wo.id} className="font-medium text-blue-900">
                  {wo.shipyard_wo_number}
                </p>
              ))}
            </div>
          )}
          <div>
            <p className="text-sm text-blue-600">Work Details</p>
            <p className="font-medium text-blue-900">
              {isEditMode
                ? existingInvoice?.invoice_work_details?.length || 0
                : allWorkItems.length}{" "}
              items
            </p>
          </div>
        </div>

        {/* Document Status */}
        <div className="mt-4 pt-4 border-t border-blue-200 space-y-1.5">
          <div className="flex items-center gap-2">
            {bastp?.storage_path ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-green-600 flex-shrink-0" />
                <span className="text-sm text-blue-800">
                  BASTP document uploaded on{" "}
                  {bastp.bastp_upload_date
                    ? new Date(bastp.bastp_upload_date).toLocaleDateString(
                        "en-US",
                        {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                        },
                      )
                    : "N/A"}
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-yellow-600 flex-shrink-0" />
                <span className="text-sm text-blue-800">
                  No BASTP document uploaded yet
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {bastp?.form_penawaran_storage_path ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-green-600 flex-shrink-0" />
                <span className="text-sm text-blue-800">
                  Form Penawaran uploaded on{" "}
                  {bastp.form_penawaran_uploaded_at
                    ? new Date(
                        bastp.form_penawaran_uploaded_at,
                      ).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                      })
                    : "N/A"}
                </span>
              </>
            ) : (
              <>
                <span className="text-sm text-blue-800">
                  No Form Penawaran uploaded (optional)
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* BASTPs on this invoice: one invoice can cover several BASTPs of the
          same vessel, priced together below. */}
      <div className="bg-white rounded-lg shadow p-6 mb-6">
        <h2 className="text-lg font-semibold text-gray-900">
          BASTPs on this invoice ({includedBastps.length})
        </h2>
        <p className="text-sm text-gray-600 mt-1">
          One invoice can cover several BASTPs of the same vessel. Their work
          details, general services and scope totals are priced together below,
          and tax is worked out once on the combined total.
        </p>
        <ul className="mt-4 divide-y divide-gray-100 border border-gray-200 rounded-lg">
          {includedBastps.map((b) => (
            <li
              key={b.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="font-medium text-gray-900 break-words">
                  {b.number}
                </p>
                <p className="text-xs text-gray-600">
                  {new Date(b.date).toLocaleDateString("en-GB", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}{" "}
                  · {(b.bastp_work_details || []).length} work details ·{" "}
                  {(b.general_services || []).length} general services
                </p>
              </div>
              {includedBastps.length > 1 && canWrite && !pricingLocked && (
                <button
                  type="button"
                  onClick={() => removeBastp(b.id)}
                  aria-label={`Remove BASTP ${b.number} from this invoice`}
                  className="inline-flex items-center gap-2 min-h-11 px-4 py-2 border border-red-300 text-red-700 rounded-lg hover:bg-red-50 transition-colors text-sm font-medium cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" /> Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {canWrite && !pricingLocked && (
          <div className="mt-4">
            <label
              htmlFor="add-bastp"
              className="block text-sm font-medium text-gray-700 mb-2"
            >
              Add another BASTP of {bastp?.vessel?.name || "this vessel"}
            </label>
            {candidates.length === 0 ? (
              <p className="text-sm text-gray-500">
                No other BASTP of this vessel is ready for invoice.
              </p>
            ) : (
              <div className="flex flex-col sm:flex-row gap-3">
                <select
                  id="add-bastp"
                  value={candidateId}
                  onChange={(e) => setCandidateId(e.target.value)}
                  className="min-h-11 flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent cursor-pointer"
                >
                  <option value="">Choose a BASTP</option>
                  {candidates.map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      {cand.number} ·{" "}
                      {new Date(cand.date).toLocaleDateString("en-GB", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}{" "}
                      · {cand.workDetailCount} work details
                      {cand.serviceCount > 0
                        ? ` · ${cand.serviceCount} general services`
                        : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addBastp}
                  disabled={!candidateId || addingBastp}
                  className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {addingBastp ? (
                    <Loader className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="w-4 h-4" aria-hidden="true" />
                  )}
                  {addingBastp ? "Adding..." : "Add BASTP"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Invoice Details Section */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-4">
            Invoice Details
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                BASTP Collection Date
              </label>
              <input
                type="date"
                value={formData.bastp_collection_date}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    bastp_collection_date: e.target.value,
                  })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Company
              </label>
              <input
                type="text"
                value={formData.company}
                onChange={(e) =>
                  setFormData({ ...formData, company: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="Company name"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Invoice Number
              </label>
              <input
                type="text"
                value={formData.invoice_number}
                onChange={(e) =>
                  setFormData({ ...formData, invoice_number: e.target.value })
                }
                readOnly={isCreateMode}
                className={`w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                  isCreateMode ? "bg-gray-100 text-gray-600 cursor-not-allowed" : ""
                }`}
                placeholder="INV-2024-001"
              />
              {isCreateMode && (
                <p className="text-xs text-gray-500 mt-1">
                  Auto-generated from the Invoice Date. Need to change it?
                  Edit the invoice after creating it.
                </p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Invoice Date
              </label>
              <input
                type="date"
                value={formData.invoice_date}
                onChange={(e) => handleInvoiceDateChange(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
              <p className="text-xs text-gray-500 mt-1">
                The date printed on the invoice.
                {isEditMode &&
                  " Changing its month also updates the invoice number."}
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Faktur Number
              </label>
              <input
                type="text"
                value={formData.faktur_number}
                onChange={(e) =>
                  setFormData({ ...formData, faktur_number: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="FP-001"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Due Date
              </label>
              <input
                type="date"
                value={formData.due_date}
                onChange={(e) =>
                  setFormData({ ...formData, due_date: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Delivery Date (to Customer)
              </label>
              <input
                type="date"
                value={formData.delivery_date}
                onChange={(e) =>
                  setFormData({ ...formData, delivery_date: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Collection Date (by Customer)
              </label>
              <input
                type="date"
                value={formData.collection_date}
                onChange={(e) =>
                  setFormData({ ...formData, collection_date: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Receiver Name (from Customer)
              </label>
              <input
                type="text"
                value={formData.receiver_name}
                onChange={(e) =>
                  setFormData({ ...formData, receiver_name: e.target.value })
                }
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="Receiver name"
              />
            </div>

            <div className="md:col-span-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={formData.payment_status}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      payment_status: e.target.checked,
                      payment_date:
                        e.target.checked && !formData.payment_date
                          ? new Date().toISOString().split("T")[0]
                          : formData.payment_date,
                    })
                  }
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-sm font-medium text-gray-700">
                  Mark as Paid
                </span>
              </label>
            </div>

            {formData.payment_status && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Payment Date
                </label>
                <input
                  type="date"
                  value={formData.payment_date}
                  onChange={(e) =>
                    setFormData({ ...formData, payment_date: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>
            )}

            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Remarks / Notes
              </label>
              <textarea
                value={formData.remarks}
                onChange={(e) =>
                  setFormData({ ...formData, remarks: e.target.value })
                }
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="Additional notes or remarks..."
              />
            </div>
          </div>
        </div>

        {/* General Services Pricing Section */}
        {includedBastps.some((b) => (b.general_services || []).length > 0) && (
            <div className="bg-white rounded-lg shadow">
              <div className="p-6 border-b border-gray-200">
                <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
                  <Wrench className="w-5 h-5" /> General Services Pricing
                </h2>
                <p className="text-sm text-gray-600 mt-1">
                  Enter the unit price for each service (per day, or per ton
                  for Fresh Water Supply). Payment price is calculated
                  automatically (Unit Price × Quantity)
                </p>
                {pricingLocked && (
                  <p className="text-sm text-yellow-700 mt-2 flex items-center gap-1">
                    <Lock className="w-3.5 h-3.5" /> Pricing is locked because
                    this invoice is marked as paid.
                  </p>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Service Name
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                        Quantity
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                        Unit Price (IDR)
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                        Payment Price (IDR)
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Remarks
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {includedBastps
                      .flatMap((b) =>
                        groupServicesForInvoice(b.general_services || []).map(
                          (line) => ({ line, b }),
                        ),
                      )
                      .map(({ line, b }) => {
                        const service = line.service;
                        const isTon = serviceUom(service) === "ton";
                        const priceItem = generalServicePrices.find(
                          (p) =>
                            p.bastp_id === b.id &&
                            p.service_type_id === service.service_type_id,
                        );

                        return (
                          <tr
                            key={`${b.id}-${line.key}`}
                            className="hover:bg-gray-50"
                          >
                            <td className="px-4 py-4">
                              <div className="text-sm font-medium text-gray-900">
                                {service.service_type?.service_name}
                              </div>
                              {includedBastps.length > 1 && (
                                <div className="text-xs text-gray-500 mt-0.5">
                                  BASTP {b.number}
                                </div>
                              )}
                              {isTon && (
                                <ul className="text-xs text-gray-500 mt-1 space-y-0.5">
                                  {line.rows.map((row: any, i: number) => (
                                    <li key={row.id}>
                                      {i + 1}.{" "}
                                      {row.start_date
                                        ? new Date(
                                            row.start_date,
                                          ).toLocaleDateString("en-GB", {
                                            day: "numeric",
                                            month: "short",
                                            year: "numeric",
                                          })
                                        : "-"}{" "}
                                      · {formatTons(row.quantity)} ton
                                      {row.remarks ? ` · ${row.remarks}` : ""}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </td>
                            <td className="px-4 py-4 text-center">
                              <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-blue-100 text-blue-800">
                                {formatLineQuantity(line)}
                              </span>
                              {isTon && line.rows.length > 1 && (
                                <div className="text-xs text-gray-500 mt-1">
                                  {line.rows.length} deliveries
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-4">
                              <input
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                value={
                                  priceItem?.unit_price === 0
                                    ? ""
                                    : priceItem?.unit_price.toString()
                                }
                                onChange={(e) =>
                                  handleServiceUnitPriceChange(
                                    b.id,
                                    service.service_type_id,
                                    e.target.value,
                                  )
                                }
                                onFocus={(e) => {
                                  e.target.select();
                                }}
                                onPaste={(e) => {
                                  e.preventDefault();
                                  const pasteData =
                                    e.clipboardData.getData("text");
                                  const numericValue = pasteData.replace(
                                    /\D/g,
                                    "",
                                  );
                                  handleServiceUnitPriceChange(
                                    b.id,
                                    service.service_type_id,
                                    numericValue,
                                  );
                                }}
                                disabled={pricingLocked}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-right disabled:bg-gray-100 disabled:cursor-not-allowed"
                                placeholder="0"
                              />
                            </td>
                            <td className="px-4 py-4 text-right">
                              <div className="text-sm font-bold text-green-900">
                                {formatCurrency(priceItem?.payment_price || 0)}
                              </div>
                              {priceItem && priceItem.unit_price > 0 && (
                                <div className="text-xs text-gray-500 mt-1">
                                  {formatCurrency(priceItem.unit_price)} ×{" "}
                                  {formatLineQuantity(line)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-4">
                              <div className="text-sm text-gray-600">
                                {/* Ton lines show each delivery's remarks
                                    in the delivery list instead */}
                                {(!isTon && service.remarks) || "-"}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

        {/* Scope Totals Pricing Section — New Building scopes billed as one total */}
        {scopeTotalPrices.length > 0 && (
          <ScopeTotalsPricing
            lines={scopeTotalPrices}
            locked={pricingLocked}
            formatCurrency={formatCurrency}
            onChange={handleScopeTotalPriceChange}
            showBastp={includedBastps.length > 1}
          />
        )}

        {/* Work Details Pricing Section */}
        <div className="bg-white rounded-lg shadow">
          <div className="p-6 border-b border-gray-200">
            <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
              <DollarSign className="w-5 h-5" /> Work Details Pricing
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Enter unit price for each work detail. Payment price will be
              calculated automatically (Unit Price × Quantity)
            </p>
            {pricingLocked && (
              <p className="text-sm text-yellow-700 mt-2 flex items-center gap-1">
                <Lock className="w-3.5 h-3.5" /> Pricing is locked because
                this invoice is marked as paid.
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Description
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Location
                  </th>
                  <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                    Quantity
                  </th>
                  <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                    UOM
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                    Unit Price (IDR)
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                    Payment Price (IDR)
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {allWorkItems.length > 0 ? (
                  allWorkItems.map((item) => {
                    const priceItem = workDetailPrices.find(
                      (p) => p.work_details_id === item.work_details_id,
                    );
                    // Only New Building work is billed through a scope total.
                    const inBilledScope =
                      isScopeTotalWorkType(
                        item.work_details?.work_order?.work_type,
                      ) &&
                      !!item.work_details?.work_scope &&
                      billedScopeKeys.has(
                        `${item.bastp_id}:${item.work_details.work_scope.id}`,
                      );
                    const materials = (
                      item.work_details?.material_control || []
                    ).filter((mc) => !mc.deleted_at);

                    return (
                      <tr key={item.id} className="hover:bg-gray-50">
                        <td className="px-4 py-4">
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {item.work_details?.description}
                            </div>
                            <div className="text-xs text-gray-500 mt-1">
                              {item.work_details?.work_scope?.work_scope || "-"}
                            </div>
                            {item.work_details?.work_order && (
                              <div className="text-xs text-gray-500 mt-1">
                                WO:{" "}
                                {
                                  item.work_details.work_order
                                    .shipyard_wo_number
                                }
                              </div>
                            )}
                            {materials.length > 0 && (
                              <div className="mt-1.5 space-y-1 border-l-2 border-blue-100 pl-2">
                                {materials.map((mc) => (
                                  <div
                                    key={mc.id}
                                    className="text-xs text-gray-600"
                                  >
                                    {mc.material_list?.material || "Material"}
                                    {mc.material_list?.specification
                                      ? ` ${mc.material_list.specification}`
                                      : ""}{" "}
                                    <span className="italic text-gray-500">
                                      ({formatMaterialDimensionDisplay(mc)})
                                    </span>{" "}
                                    —{" "}
                                    <span className="font-medium">
                                      {formatMaterialTotal(
                                        mc.total_amount ?? mc.amount,
                                      )}{" "}
                                      {mc.uom}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="text-sm text-gray-900">
                            {item.work_details?.location?.location || "-"}
                          </div>
                        </td>
                        <td className="px-4 py-4 text-center">
                          <div className="text-sm font-medium text-gray-900">
                            {item.work_details?.quantity}
                          </div>
                        </td>
                        <td className="px-4 py-4 text-center">
                          <div className="text-sm text-gray-600">
                            {item.work_details?.uom || "-"}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            value={
                              priceItem?.unit_price === 0
                                ? ""
                                : priceItem?.unit_price.toString()
                            }
                            onChange={(e) =>
                              handleUnitPriceChange(
                                item.work_details_id,
                                e.target.value,
                              )
                            }
                            onFocus={(e) => {
                              e.target.select();
                            }}
                            onPaste={(e) => {
                              e.preventDefault();
                              const pasteData = e.clipboardData.getData("text");
                              const numericValue = pasteData.replace(/\D/g, "");
                              handleUnitPriceChange(
                                item.work_details_id,
                                numericValue,
                              );
                            }}
                            disabled={
                              pricingLocked ||
                              !!item.work_details?.cancelled_at ||
                              (inBilledScope &&
                                (priceItem?.unit_price ?? 0) === 0)
                            }
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-right disabled:bg-gray-100 disabled:cursor-not-allowed"
                            placeholder="0"
                          />
                          {inBilledScope && (
                            <div
                              className={`text-xs mt-1 text-right ${
                                (priceItem?.unit_price ?? 0) > 0
                                  ? "text-red-700"
                                  : "text-gray-500"
                              }`}
                            >
                              {(priceItem?.unit_price ?? 0) > 0
                                ? "Billed in the scope total too: clear this price"
                                : "Included in the scope total"}
                            </div>
                          )}
                          {item.work_details?.cancelled_at ? (
                            <div className="text-xs text-gray-500 mt-1 text-right inline-flex items-center gap-1 justify-end w-full">
                              <Ban className="w-3 h-3" /> Cancelled — billed at
                              Rp 0
                            </div>
                          ) : (
                            item.work_details?.ppic_price != null && (
                              <div className="text-xs text-gray-500 mt-1 text-right">
                                PPIC price:{" "}
                                {formatCurrency(item.work_details.ppic_price)}
                              </div>
                            )
                          )}
                        </td>
                        <td className="px-4 py-4 text-right">
                          <div className="text-sm font-bold text-blue-900">
                            {formatCurrency(priceItem?.payment_price || 0)}
                          </div>
                          {priceItem && priceItem.unit_price > 0 && (
                            <div className="text-xs text-gray-500 mt-1">
                              {formatCurrency(priceItem.unit_price)} ×{" "}
                              {priceItem.quantity}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-gray-500"
                    >
                      No work details available
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Total Summary */}
        <div className="bg-gradient-to-r from-blue-50 to-green-50 rounded-lg shadow-lg p-6 mt-6">
          <div className="space-y-4">
            {/* Subtotals */}
            <div className="flex justify-between items-center pb-4 border-b border-gray-300">
              <div>
                <h3 className="text-lg font-semibold text-gray-900">
                  Invoice Breakdown
                </h3>
                <p className="text-sm text-gray-600 mt-1">
                  Work Details + General Services
                  {scopeTotalPrices.length > 0 ? " + Scope Totals" : ""}
                </p>
              </div>
              <div className="text-right">
                <div className="text-sm text-gray-600 space-y-1">
                  <div className="flex justify-between gap-8">
                    <span className="text-blue-700">Work Details:</span>
                    <span className="font-medium">
                      {formatCurrency(
                        workDetailPrices.reduce(
                          (sum, item) => sum + item.payment_price,
                          0,
                        ),
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between gap-8">
                    <span className="text-green-700">General Services:</span>
                    <span className="font-medium">
                      {formatCurrency(
                        generalServicePrices.reduce(
                          (sum, item) => sum + item.payment_price,
                          0,
                        ),
                      )}
                    </span>
                  </div>
                  {scopeTotalPrices.length > 0 && (
                    <div className="flex justify-between gap-8">
                      <span className="text-amber-700">Scope Totals:</span>
                      <span className="font-medium">
                        {formatCurrency(
                          scopeTotalPrices.reduce(
                            (sum, item) => sum + item.payment_price,
                            0,
                          ),
                        )}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Total Before Tax */}
            <div className="flex justify-between items-center py-2">
              <div className="text-base font-semibold text-gray-900">
                Subtotal (Before Tax)
              </div>
              <div className="text-2xl font-bold text-blue-900">
                {formatCurrency(calculateTotalPriceBefore())}
              </div>
            </div>

            {/* Down payment (New Building) */}
            {showDownPayment && (
              <div className="bg-white/50 rounded-lg p-4 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <label
                      htmlFor="down-payment"
                      className="text-sm font-medium text-gray-700"
                    >
                      Down Payment (DP)
                    </label>
                    <p className="text-xs text-gray-600">
                      Already received. It is deducted after tax is worked out,
                      so PPN and PPh 23 stay on the full subtotal.
                    </p>
                  </div>
                  <input
                    id="down-payment"
                    type="text"
                    inputMode="numeric"
                    value={formData.down_payment}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        down_payment: e.target.value
                          .replace(/\D/g, "")
                          .replace(/^0+(?=\d)/, ""),
                      })
                    }
                    onFocus={(e) => e.target.select()}
                    disabled={pricingLocked}
                    placeholder="0"
                    className="min-h-11 w-full sm:w-56 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-right font-bold disabled:bg-gray-100 disabled:cursor-not-allowed"
                  />
                </div>
                {calculateDownPayment() > 0 && (
                  <>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-700">Down Payment (DP)</span>
                      <span className="font-medium text-red-900">
                        - {formatCurrency(calculateDownPayment())}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-sm font-semibold">
                      <span className="text-gray-900">
                        Subtotal After DP (Before Tax)
                      </span>
                      <span className="text-blue-900">
                        {formatCurrency(calculateSubtotalAfterDownPayment())}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Tax Breakdown */}
            <div className="bg-white/50 rounded-lg p-4 space-y-2">
              <label className="flex items-center gap-2 pb-1">
                <input
                  type="checkbox"
                  checked={formData.ppn_applicable}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      ppn_applicable: e.target.checked,
                    })
                  }
                  disabled={pricingLocked}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed"
                />
                <span className="text-sm font-medium text-gray-700">
                  Apply PPN (11%)
                </span>
              </label>
              <div className="flex justify-between items-center text-sm">
                <span className="text-gray-700">
                  PPN (11% of Subtotal
                  {calculateDownPayment() > 0 ? ", before DP" : ""})
                  {!formData.ppn_applicable && " — Not Applied"}
                </span>
                <span className="font-medium text-green-900">
                  + {formatCurrency(calculatePPN())}
                </span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-gray-700">
                  PPh 23 (2% of Subtotal
                  {calculateDownPayment() > 0 ? ", before DP" : ""})
                </span>
                <span className="font-medium text-red-900">
                  - {formatCurrency(calculatePPH23())}
                </span>
              </div>
            </div>

            {/* Grand Total */}
            <div className="flex justify-between items-center pt-4 border-t-2 border-gray-400">
              <div>
                <h3 className="text-xl font-bold text-gray-900">
                  Grand Total (After Tax)
                </h3>
                <p className="text-xs text-gray-600 mt-1">
                  {calculateDownPayment() > 0
                    ? "Subtotal - DP + PPN - PPh 23"
                    : "Subtotal + PPN - PPh 23"}
                </p>
              </div>
              <div className="text-right">
                <div className="text-3xl font-bold text-green-900">
                  {formatCurrency(calculateTotalPriceAfter())}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex justify-between items-center mt-6">
          {isEditMode && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={saving}
              className="px-6 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              <Trash2 className="w-4 h-4" /> Delete Invoice
            </button>
          )}

          <div className={`flex gap-4 ${!isEditMode ? "ml-auto" : ""}`}>
            <button
              type="button"
              onClick={goBack}
              className="px-6 py-3 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors"
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                saving ||
                blockResubmitAsPaid ||
                calculateTotalPriceBefore() === 0
              }
              title={
                blockResubmitAsPaid
                  ? 'Uncheck "Mark as Paid" to make changes'
                  : undefined
              }
              className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {saving ? (
                <>
                  <Loader className="w-4 h-4 animate-spin" />
                  {isEditMode ? "Updating..." : "Creating..."}
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />{" "}
                  {isEditMode ? "Update Invoice" : "Create Invoice"}
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Document Viewer Modal */}
      {showDocumentModal && documentUrl && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[90vh] flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <FileText className="w-5 h-5" /> {currentDocumentLabel} -{" "}
                {bastp?.number}
              </h3>
              <button
                onClick={handleCloseModal}
                className="text-gray-500 hover:text-gray-700"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-hidden bg-gray-100 p-4">
              {getFileType(currentStoragePath) === "pdf" ? (
                <div className="w-full h-[70vh] bg-white rounded-lg overflow-hidden">
                  <iframe
                    src={`${documentUrl}#view=FitH`}
                    className="w-full h-full border-0"
                    title={`${currentDocumentLabel} Viewer`}
                    style={{ minHeight: "70vh" }}
                  />
                </div>
              ) : getFileType(currentStoragePath) === "image" ? (
                <div className="flex items-center justify-center h-full">
                  <img
                    src={documentUrl}
                    alt={currentDocumentLabel}
                    className="max-w-full max-h-full object-contain"
                  />
                </div>
              ) : (
                <div className="flex items-center justify-center h-full">
                  <div className="text-center">
                    <p className="text-gray-600 mb-4 text-lg flex items-center gap-2 justify-center">
                      <FileText className="w-5 h-5" /> Cannot preview this file
                      type in browser
                    </p>
                    <a
                      href={documentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bg-blue-600 text-white px-6 py-3 rounded-lg hover:bg-blue-700 inline-block"
                    >
                      Open in New Tab
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-200 flex justify-between items-center bg-white">
              <p className="text-xs text-gray-500 flex items-center gap-1">
                <Lock className="w-3 h-3" /> Secure signed URL - Expires in 5
                minutes
              </p>
              <div className="flex gap-2">
                <a
                  href={documentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 inline-flex items-center gap-2 text-sm font-medium"
                >
                  <ExternalLink className="w-4 h-4" /> New Tab
                </a>
                <a
                  href={documentUrl}
                  download={`${currentDocumentLabel.replace(/\s+/g, "-")}-${bastp?.number}.pdf`}
                  className="bg-green-600 text-white px-4 py-2 rounded-lg hover:bg-green-700 inline-flex items-center gap-2 text-sm font-medium"
                >
                  <Download className="w-4 h-4" /> Download
                </a>
                <button
                  onClick={handleCloseModal}
                  className="bg-gray-600 text-white px-4 py-2 rounded-lg hover:bg-gray-700 text-sm font-medium"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
