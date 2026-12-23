import { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import type { Invoice, InvoiceReturnTarget } from "../../types/invoiceTypes";
import { useReactToPrint } from "react-to-print";
import InvoicePrint from "./InvoicePrint";
import BastpPrintButton from "../bastp/BastpPrintButton";
import {
  activeScopeTotals,
  formatScopeTotalQuantity,
} from "../../utils/scopeTotals";
import { attachInvoiceBastps } from "../../utils/invoiceBastps";
import { linkedBastpWorkOrders } from "../../utils/bastpWorkOrders";
import { useAuth } from "../../hooks/useAuth";
import { ActivityLogService } from "../../services/activityLogService";
import {
  formatMaterialDimensionDisplay,
  formatMaterialTotal,
} from "../../utils/materialCalculations";
import {
  formatLineQuantity,
  formatTons,
  groupServicesForInvoice,
  isTonService,
  serviceUom,
} from "../../utils/generalServices";
import {
  ArrowLeft,
  FileText,
  Printer,
  Edit,
  CheckCircle2,
  Clock,
  Wrench,
  Scale,
  X,
  Lock,
  ExternalLink,
  Download,
  FileSpreadsheet,
  Loader,
  User,
  MapPin,
  Calendar,
  Ban,
} from "lucide-react";
import LoadingState from "../common/LoadingState";

// Header action buttons: one shared shape, three tones (the one main action,
// a blue outline for printing, and a quiet outline for the BASTP documents).
const actionButton =
  "inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50";
const actionPrimary = "bg-blue-600 text-white shadow-sm hover:bg-blue-700";
const actionAccent =
  "border border-blue-200 bg-white text-blue-700 hover:bg-blue-50";
const actionNeutral =
  "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50";

export default function InvoiceDetails() {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  // Where this page was opened from (invoice list with its tab/page, or a
  // BASTP). Falls back to the plain list for a direct link.
  const from = (location.state as { from?: InvoiceReturnTarget } | null)?.from;
  const backLabel = from?.path.startsWith("/bastp")
    ? "Back to BASTP"
    : "Back to Invoices";
  const goBack = () =>
    navigate(from?.path ?? "/invoices", { state: from?.state });
  const { isReadOnly, canAccess } = useAuth();
  const canWrite = canAccess("invoices") && !isReadOnly;

  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profilesMap, setProfilesMap] = useState<
    Record<number, { id: number; name: string; email: string }>
  >({});

  // Quick payment-status update (no need to open the edit form just to mark
  // an invoice paid).
  const [showMarkPaidForm, setShowMarkPaidForm] = useState(false);
  const [markPaidDate, setMarkPaidDate] = useState(
    () => new Date().toISOString().split("T")[0],
  );
  const [updatingPayment, setUpdatingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Document viewer states
  const [viewingDocument, setViewingDocument] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [currentStoragePath, setCurrentStoragePath] = useState<string | null>(
    null,
  );
  const [currentDocumentLabel, setCurrentDocumentLabel] =
    useState<string>("BASTP Document");

  const printRef = useRef<HTMLDivElement>(null);
  const [showPrintPreview, setShowPrintPreview] = useState(false);

  useEffect(() => {
    if (invoiceId) {
      fetchInvoiceDetails();
    }
  }, [invoiceId]);

  const fetchInvoiceDetails = async () => {
    try {
      setLoading(true);
      setError(null);

      const { data, error: fetchError } = await supabase
        .from("invoice_details")
        .select(
          `
          *,
          bastp:bastp_id (
            id,
            number,
            date,
            status,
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
          ),
          invoice_bastps (
            id,
            bastp_id
          ),
          invoice_work_details (
            id,
            work_details_id,
            unit_price,
            payment_price,
            work_details:work_details_id (
              id,
              description,
              quantity,
              uom,
              ppic_price,
              cancelled_at,
              pic,
              planned_start_date,
              target_close_date,
              actual_start_date,
              actual_close_date,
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
                customer_wo_number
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
          )
        `,
        )
        .eq("id", invoiceId)
        .is("deleted_at", null)
        .single();

      if (fetchError) throw fetchError;

      // Some invoices already have duplicate invoice_work_details rows for
      // the same work_details_id — saved before ManageInvoice started
      // excluding soft-deleted bastp_work_details links — so the same work
      // detail rendered (and was priced) twice. Keep the first occurrence
      // here so this read-only view and the print view it feeds both show
      // each item once, regardless of what's still sitting in the table.
      if (data.invoice_work_details) {
        const seenWorkDetailIds = new Set<number>();
        data.invoice_work_details = data.invoice_work_details.filter(
          (item: { work_details_id: number }) => {
            if (seenWorkDetailIds.has(item.work_details_id)) return false;
            seenWorkDetailIds.add(item.work_details_id);
            return true;
          },
        );
      }

      // An invoice can cover several BASTPs: `data.bastp` becomes the first
      // BASTP with the general services and scope totals of all of them.
      await attachInvoiceBastps(data);

      setInvoice(data);

      // Names come from the get_all_profiles RPC rather than an embedded
      // profiles join — RLS silently nulls out a direct join to another
      // user's profile row, which left "Created By" blank for anyone but
      // the invoice's own creator (same bug already fixed on BASTPDetails).
      const { data: allProfiles, error: profilesError } =
        await supabase.rpc("get_all_profiles");
      if (profilesError) {
        console.error("Error fetching profiles:", profilesError);
      }
      const map: Record<number, { id: number; name: string; email: string }> =
        {};
      (allProfiles || []).forEach(
        (profile: { id: number; name: string; email: string }) => {
          map[profile.id] = profile;
        },
      );
      setProfilesMap(map);
    } catch (err) {
      console.error("Error fetching invoice:", err);
      setError(err instanceof Error ? err.message : "Failed to load invoice");
    } finally {
      setLoading(false);
    }
  };

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return "-";
    return new Date(dateString).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      minimumFractionDigits: 0,
    }).format(amount);
  };

  const handleConfirmMarkAsPaid = async () => {
    if (!invoice) return;
    if (!markPaidDate) {
      setPaymentError("Please select a payment date");
      return;
    }

    try {
      setUpdatingPayment(true);
      setPaymentError(null);

      const { error: updateError } = await supabase
        .from("invoice_details")
        .update({
          payment_status: true,
          payment_date: markPaidDate,
          updated_at: new Date().toISOString(),
        })
        .eq("id", invoice.id);

      if (updateError) throw updateError;

      await ActivityLogService.logActivity({
        action: "update",
        tableName: "invoice_details",
        recordId: invoice.id,
        oldData: { payment_status: false, payment_date: invoice.payment_date },
        newData: { payment_status: true, payment_date: markPaidDate },
        description: `Marked invoice ${invoice.invoice_number || invoice.id} as paid`,
      });

      setInvoice({
        ...invoice,
        payment_status: true,
        payment_date: markPaidDate,
      });
      setShowMarkPaidForm(false);
    } catch (err) {
      console.error("Error marking invoice as paid:", err);
      setPaymentError(
        err instanceof Error ? err.message : "Failed to update payment status",
      );
    } finally {
      setUpdatingPayment(false);
    }
  };

  const handleMarkAsUnpaid = async () => {
    if (!invoice) return;
    if (
      !window.confirm(
        "Mark this invoice as unpaid again? This clears the recorded payment date.",
      )
    ) {
      return;
    }

    try {
      setUpdatingPayment(true);
      setPaymentError(null);

      const { error: updateError } = await supabase
        .from("invoice_details")
        .update({
          payment_status: false,
          payment_date: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", invoice.id);

      if (updateError) throw updateError;

      await ActivityLogService.logActivity({
        action: "update",
        tableName: "invoice_details",
        recordId: invoice.id,
        oldData: { payment_status: true, payment_date: invoice.payment_date },
        newData: { payment_status: false, payment_date: null },
        description: `Reverted invoice ${invoice.invoice_number || invoice.id} to unpaid`,
      });

      setInvoice({ ...invoice, payment_status: false, payment_date: null });
    } catch (err) {
      console.error("Error reverting invoice to unpaid:", err);
      setPaymentError(
        err instanceof Error ? err.message : "Failed to update payment status",
      );
    } finally {
      setUpdatingPayment(false);
    }
  };

  // Calculate subtotals
  const calculateWorkDetailsTotal = () => {
    return (
      invoice?.invoice_work_details?.reduce(
        (sum: number, item: any) => sum + (item.payment_price || 0),
        0,
      ) || 0
    );
  };

  const scopeTotals = activeScopeTotals(invoice?.bastp?.bastp_scope_totals);
  const multiBastp = (invoice?.bastps?.length ?? 0) > 1;

  const calculateScopeTotalsTotal = () =>
    scopeTotals.reduce((sum, total) => sum + (Number(total.payment_price) || 0), 0);

  const calculateGeneralServicesTotal = () => {
    return (
      invoice?.bastp?.general_services?.reduce(
        (sum: number, service: any) => sum + (service.payment_price || 0),
        0,
      ) || 0
    );
  };

  // The Excel library is large, so the builder is loaded only on click.
  const handleExportExcel = async () => {
    if (!invoice) return;
    try {
      setExportingExcel(true);
      setDocumentError(null);
      const { buildInvoiceWorkbook, downloadInvoiceWorkbook } = await import(
        "../../utils/invoiceExcelExport"
      );
      const buffer = await buildInvoiceWorkbook(invoice);
      downloadInvoiceWorkbook(buffer, invoice.invoice_number || String(invoice.id));
    } catch (err) {
      console.error("Error exporting invoice to Excel:", err);
      setDocumentError(
        err instanceof Error ? err.message : "Failed to export to Excel",
      );
    } finally {
      setExportingExcel(false);
    }
  };

  // Print handler
  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: `Invoice-${invoice?.invoice_number || invoiceId}`,
    pageStyle: `
    @page {
      size: A4;
      margin: 0;
    }
    @media print {
      body {
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .no-print {
        display: none !important;
      }
    }
  `,
  });

  // View document with modal — reused for both the BASTP's own uploaded
  // document and its Form Penawaran, which live in the same storage bucket.
  const handleViewDocument = async (
    storagePath: string | null | undefined,
    documentLabel: string = "BASTP Document",
  ) => {
    if (!storagePath) {
      setDocumentError("No document available");
      return;
    }

    try {
      setViewingDocument(true);
      setDocumentError(null);

      const { data, error: signedUrlError } = await supabase.storage
        .from("bastp")
        .createSignedUrl(storagePath, 300); // 5 minutes

      if (signedUrlError) throw signedUrlError;

      setCurrentStoragePath(storagePath);
      setCurrentDocumentLabel(documentLabel);
      setDocumentUrl(data.signedUrl);
      setShowDocumentModal(true);
    } catch (err) {
      console.error("Error accessing document:", err);
      setDocumentError("Failed to view document. Please try again.");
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
    return <LoadingState label="Loading invoice..." />;
  }

  if (error || !invoice) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <div className="bg-red-50 border border-red-200 rounded-lg p-6">
          <h3 className="text-red-800 font-medium text-lg">Error</h3>
          <p className="text-red-600 mt-2">{error || "Invoice not found"}</p>
          <button
            onClick={goBack}
            className="mt-4 bg-red-600 text-white px-4 py-2 rounded-lg hover:bg-red-700"
          >
            {backLabel}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <button
            onClick={goBack}
            className="text-blue-600 hover:text-blue-800 mb-4 flex items-center gap-2"
          >
            <ArrowLeft className="w-4 h-4" /> {backLabel}
          </button>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Invoice Details</h1>
          <p className="text-gray-600 mt-2 break-words">
            {invoice.invoice_number || "Draft Invoice"}
          </p>
        </div>
        {/* Two groups so the main actions read first: Print / Edit the
            invoice itself, then the BASTP documents behind it. Two buttons
            per row on a phone, a wrapping row from sm up. */}
        <div className="flex flex-col gap-2 lg:items-end">
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap lg:justify-end [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
            <button
              onClick={() => setShowPrintPreview(true)}
              className={`${actionButton} ${actionAccent}`}
            >
              <Printer className="w-4 h-4" /> Print Invoice
            </button>
            <button
              onClick={handleExportExcel}
              disabled={exportingExcel}
              className={`${actionButton} ${actionAccent}`}
            >
              {exportingExcel ? (
                <Loader className="w-4 h-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4" />
              )}{" "}
              {exportingExcel ? "Exporting..." : "Export Excel"}
            </button>
            {!isReadOnly && (
              <button
                onClick={() =>
                  navigate(`/invoices/edit/${invoice.id}`, { state: { from } })
                }
                className={`${actionButton} ${actionPrimary}`}
              >
                <Edit className="w-4 h-4" /> Edit Invoice
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap lg:justify-end [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
            {invoice.bastp?.id && !multiBastp && (
              <button
                onClick={() =>
                  navigate(`/bastp/${invoice.bastp?.id}`, {
                    state: {
                      from: {
                        path: `/invoices/${invoice.id}`,
                        state: { from },
                      },
                    },
                  })
                }
                className={`${actionButton} ${actionNeutral}`}
              >
                <ExternalLink className="w-4 h-4" /> View Full BASTP
              </button>
            )}
            {invoice.bastp?.id && !multiBastp && (
              <BastpPrintButton
                bastpId={invoice.bastp.id}
                label="Print BASTP"
                className={`${actionButton} ${actionNeutral}`}
              />
            )}
            {invoice.bastp?.storage_path && !multiBastp && (
              <button
                onClick={() =>
                  handleViewDocument(
                    invoice.bastp?.storage_path,
                    "BASTP Document",
                  )
                }
                disabled={viewingDocument}
                className={`${actionButton} ${actionNeutral}`}
              >
                <FileText className="w-4 h-4" /> View BASTP
              </button>
            )}
            {invoice.bastp?.form_penawaran_storage_path && !multiBastp && (
              <button
                onClick={() =>
                  handleViewDocument(
                    invoice.bastp?.form_penawaran_storage_path,
                    "Form Penawaran",
                  )
                }
                disabled={viewingDocument}
                className={`${actionButton} ${actionNeutral}`}
              >
                <FileText className="w-4 h-4" /> Form Penawaran
              </button>
            )}
          </div>
        </div>
      </div>

      {documentError && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4">
          <p className="text-red-700 text-sm">{documentError}</p>
        </div>
      )}

      {/* Payment Status Banner */}
      <div
        className={`rounded-lg p-4 mb-6 ${
          invoice.payment_status
            ? "bg-green-50 border border-green-200"
            : "bg-yellow-50 border border-yellow-200"
        }`}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {invoice.payment_status ? (
              <CheckCircle2 className="w-8 h-8 text-green-600" />
            ) : (
              <Clock className="w-8 h-8 text-yellow-600" />
            )}
            <div>
              <h3
                className={`font-semibold ${
                  invoice.payment_status ? "text-green-900" : "text-yellow-900"
                }`}
              >
                {invoice.payment_status
                  ? "Payment Received"
                  : "Payment Pending"}
              </h3>
              {invoice.payment_status && invoice.payment_date && (
                <p className="text-sm text-green-700">
                  Paid on {formatDate(invoice.payment_date)}
                </p>
              )}
              {!invoice.payment_status && invoice.due_date && (
                <p className="text-sm text-yellow-700">
                  Expected payment by {formatDate(invoice.due_date)}
                </p>
              )}
            </div>
          </div>
          <div className="text-right">
            <p className="text-sm text-gray-600">Total Amount (After Tax)</p>
            <p className="text-2xl font-bold text-gray-900">
              {formatCurrency(invoice.total_price_after || 0)}
            </p>
          </div>
        </div>

        {canWrite && (
          <div className="mt-4 pt-4 border-t border-black/10">
            {paymentError && (
              <p className="text-sm text-red-700 mb-3">{paymentError}</p>
            )}
            {invoice.payment_status ? (
              <button
                onClick={handleMarkAsUnpaid}
                disabled={updatingPayment}
                className="text-sm font-medium text-green-800 hover:text-green-950 underline disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Mark as unpaid (correct a mistake)
              </button>
            ) : showMarkPaidForm ? (
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Payment Date
                  </label>
                  <input
                    type="date"
                    value={markPaidDate}
                    onChange={(e) => setMarkPaidDate(e.target.value)}
                    className="px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  />
                </div>
                <button
                  onClick={handleConfirmMarkAsPaid}
                  disabled={updatingPayment}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {updatingPayment && (
                    <Loader className="w-4 h-4 animate-spin" />
                  )}
                  Confirm Paid
                </button>
                <button
                  onClick={() => {
                    setShowMarkPaidForm(false);
                    setPaymentError(null);
                  }}
                  disabled={updatingPayment}
                  className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setShowMarkPaidForm(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm font-medium"
              >
                <CheckCircle2 className="w-4 h-4" /> Mark as Paid
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content - 2 columns */}
        <div className="lg:col-span-2 space-y-6">
          {/* BASTP Information */}
          <div className="bg-white rounded-lg shadow p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-semibold text-gray-900">
                BASTP Information
              </h2>
              {(invoice.bastp?.storage_path ||
                invoice.bastp?.form_penawaran_storage_path) && (
                <span className="inline-flex items-center gap-1 text-xs text-green-600 font-medium">
                  <CheckCircle2 className="w-3 h-3" /> Document Available
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-4">
              {multiBastp ? (
                <div className="col-span-2">
                  <p className="text-sm text-gray-600">
                    BASTPs on this invoice ({invoice.bastps?.length})
                  </p>
                  <ul className="mt-1 divide-y divide-gray-100 border border-gray-200 rounded-lg">
                    {invoice.bastps?.map((b) => (
                      <li
                        key={b.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-gray-900 break-words">
                            {b.number}
                          </p>
                          <p className="text-xs text-gray-600">
                            {formatDate(b.date)} ·{" "}
                            {b.status?.replace(/_/g, " ")}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`/bastp/${b.id}`, {
                                state: {
                                  from: {
                                    path: `/invoices/${invoice.id}`,
                                    state: { from },
                                  },
                                },
                              })
                            }
                            className={`${actionButton} ${actionNeutral}`}
                          >
                            <ExternalLink className="w-4 h-4" /> View
                          </button>
                          <BastpPrintButton
                            bastpId={b.id}
                            label="Print"
                            className={`${actionButton} ${actionNeutral}`}
                          />
                          {b.storage_path && (
                            <button
                              type="button"
                              onClick={() =>
                                handleViewDocument(
                                  b.storage_path,
                                  "BASTP Document",
                                )
                              }
                              disabled={viewingDocument}
                              className={`${actionButton} ${actionNeutral}`}
                            >
                              <FileText className="w-4 h-4" /> Document
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <>
              <div>
                <p className="text-sm text-gray-600">BASTP Number</p>
                <p className="font-medium text-gray-900">
                  {invoice.bastp?.number}
                </p>
              </div>
              <div>
                <p className="text-sm text-gray-600">BASTP Date</p>
                <p className="font-medium text-gray-900">
                  {formatDate(invoice.bastp?.date)}
                </p>
              </div>
              <div>
                <p className="text-sm text-gray-600">BASTP Status</p>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                  {invoice.bastp?.status?.replace(/_/g, " ")}
                </span>
              </div>
                </>
              )}
              {/* A BASTP stops at INVOICED; whether the invoice has been paid
                  is tracked on the invoice itself. */}
              <div>
                <p className="text-sm text-gray-600">Payment Status</p>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    invoice.payment_status
                      ? "bg-green-100 text-green-800"
                      : "bg-yellow-100 text-yellow-800"
                  }`}
                >
                  {invoice.payment_status ? "PAID" : "UNPAID"}
                </span>
                {invoice.payment_status && invoice.payment_date && (
                  <p className="text-xs text-gray-500 mt-1">
                    {formatDate(invoice.payment_date)}
                  </p>
                )}
              </div>
              <div>
                <p className="text-sm text-gray-600">Vessel Name</p>
                <p className="font-medium text-gray-900">
                  {invoice.bastp?.vessel?.name}
                </p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Vessel Type</p>
                <p className="font-medium text-gray-900">
                  {invoice.bastp?.vessel?.type}
                </p>
              </div>
              <div className="col-span-2">
                <p className="text-sm text-gray-600">Company</p>
                <p className="font-medium text-gray-900">
                  {invoice.bastp?.vessel?.company}
                </p>
              </div>
              {linkedBastpWorkOrders(invoice.bastp).length > 0 && (
                <div className="col-span-2">
                  <p className="text-sm text-gray-600">Work Order</p>
                  {linkedBastpWorkOrders(invoice.bastp).map((wo) => (
                    <p key={wo.id} className="font-medium text-gray-900">
                      {wo.shipyard_wo_number}
                      {wo.customer_wo_number && (
                        <span className="font-normal text-gray-600">
                          {" "}
                          · Customer WO: {wo.customer_wo_number}
                        </span>
                      )}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Scope Totals Pricing — New Building scopes billed as one total */}
          {scopeTotals.length > 0 && (
            <div className="bg-white rounded-lg shadow p-6">
              <h2 className="text-xl font-semibold text-gray-900 mb-4 flex items-center gap-2">
                <Scale className="w-5 h-5" aria-hidden="true" /> Scope Totals &
                Pricing
              </h2>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Work Scope
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                        Quantity
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                        Unit Price
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                        Amount
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Remarks
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {scopeTotals.map((total) => (
                      <tr key={total.id} className="hover:bg-gray-50">
                        <td className="px-4 py-4 text-sm font-medium text-gray-900">
                          {total.work_scope?.work_scope ||
                            `Scope ${total.work_scope_id}`}
                        </td>
                        <td className="px-4 py-4 text-center">
                          <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-blue-100 text-blue-800">
                            {formatScopeTotalQuantity(total)}
                          </span>
                        </td>
                        <td className="px-4 py-4 text-right text-sm text-gray-900">
                          {formatCurrency(Number(total.unit_price) || 0)}
                          <span className="text-xs text-gray-500">
                            {" "}
                            / {total.uom}
                          </span>
                        </td>
                        <td className="px-4 py-4 text-right text-sm font-bold text-green-900">
                          {formatCurrency(Number(total.payment_price) || 0)}
                        </td>
                        <td className="px-4 py-4 text-sm text-gray-600">
                          {total.remarks || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-gray-50">
                    <tr>
                      <td
                        colSpan={3}
                        className="px-4 py-4 text-right font-semibold text-gray-900"
                      >
                        Subtotal (Scope Totals):
                      </td>
                      <td className="px-4 py-4 text-right text-base font-bold text-green-900">
                        {formatCurrency(calculateScopeTotalsTotal())}
                      </td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* General Services Pricing */}
          {invoice.bastp?.general_services &&
            invoice.bastp.general_services.length > 0 && (
              <div className="bg-white rounded-lg shadow p-6">
                <h2 className="text-xl font-semibold text-gray-900 mb-4 flex items-center gap-2">
                  <Wrench className="w-5 h-5" /> General Services & Pricing
                </h2>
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
                          Unit Price
                        </th>
                        <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                          Amount
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Remarks
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {groupServicesForInvoice(
                        invoice.bastp.general_services as any[],
                      ).map((line) => {
                        const service = line.service;
                        const isTon = isTonService(service);
                        return (
                          <tr key={line.key} className="hover:bg-gray-50">
                            <td className="px-4 py-4">
                              <div className="text-sm font-medium text-gray-900">
                                {service.service_type?.service_name}
                              </div>
                              {isTon && (
                                <ul className="text-xs text-gray-500 mt-1 space-y-0.5">
                                  {line.rows.map((row: any, i: number) => (
                                    <li key={row.id}>
                                      {i + 1}. {formatDate(row.start_date)} ·{" "}
                                      {formatTons(row.quantity)} ton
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
                            <td className="px-4 py-4 text-right">
                              <div className="text-sm text-gray-900">
                                {formatCurrency(line.unit_price)}
                                <span className="text-xs text-gray-500">
                                  {" "}
                                  / {serviceUom(service)}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-4 text-right">
                              <div className="text-sm font-bold text-green-900">
                                {formatCurrency(line.payment_price)}
                              </div>
                              <div className="text-xs text-gray-500 mt-1">
                                {formatCurrency(line.unit_price)} ×{" "}
                                {formatLineQuantity(line)}
                              </div>
                            </td>
                            <td className="px-4 py-4">
                              <div className="text-sm text-gray-600">
                                {(!isTon && service.remarks) || "-"}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-gray-50">
                      <tr>
                        <td
                          colSpan={3}
                          className="px-4 py-4 text-right font-semibold text-gray-900"
                        >
                          Subtotal (General Services):
                        </td>
                        <td className="px-4 py-4 text-right">
                          <div className="text-base font-bold text-green-900">
                            {formatCurrency(calculateGeneralServicesTotal())}
                          </div>
                        </td>
                        <td></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

          {/* Work Details & Pricing */}
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-xl font-semibold text-gray-900 mb-4">
              Work Details & Pricing
            </h2>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Work Order & Details
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                      Location & Scope
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                      Qty
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                      Unit Price
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {invoice.invoice_work_details?.map((item) => (
                    <tr key={item.id} className="hover:bg-gray-50">
                      <td className="px-4 py-4">
                        <div className="text-sm">
                          {/* Work Order Info */}
                          {item.work_details?.work_order && (
                            <div className="mb-2 pb-2 border-b border-gray-200">
                              <div className="flex items-center gap-2 mb-1">
                                <span className="text-xs font-semibold text-blue-600">
                                  WORK ORDER
                                </span>
                              </div>
                              <div className="text-xs text-gray-600 space-y-1">
                                <div>
                                  <span className="font-medium">
                                    Shipyard WO:
                                  </span>{" "}
                                  {item.work_details.work_order
                                    .shipyard_wo_number || "-"}
                                </div>
                                <div>
                                  <span className="font-medium">
                                    Customer WO:
                                  </span>{" "}
                                  {item.work_details.work_order
                                    .customer_wo_number || "-"}
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Work Details Description */}
                          <div className="font-medium text-gray-900 mb-1 flex items-center gap-2">
                            {item.work_details?.description}
                            {item.work_details?.cancelled_at && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-gray-200 text-gray-600">
                                <Ban className="w-3 h-3" /> Cancelled
                              </span>
                            )}
                          </div>
                          {item.work_details?.pic && (
                            <div className="text-xs text-gray-500 flex items-center gap-1">
                              <User className="w-3 h-3" /> PIC:{" "}
                              {item.work_details.pic}
                            </div>
                          )}
                          {(() => {
                            const materials = (
                              item.work_details?.material_control || []
                            ).filter((mc) => !mc.deleted_at);
                            return (
                              materials.length > 0 && (
                                <div className="mt-1.5 space-y-1 border-l-2 border-blue-100 pl-2">
                                  {materials.map((mc) => (
                                    <div
                                      key={mc.id}
                                      className="text-xs text-gray-600"
                                    >
                                      {mc.material_list?.material ||
                                        "Material"}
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
                              )
                            );
                          })()}
                          {(item.work_details?.planned_start_date ||
                            item.work_details?.target_close_date) && (
                            <div className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                              <Calendar className="w-3 h-3 flex-shrink-0" />
                              Planned:{" "}
                              {formatDate(item.work_details.planned_start_date)}
                              {" – "}
                              {formatDate(item.work_details.target_close_date)}
                            </div>
                          )}
                          {(item.work_details?.actual_start_date ||
                            item.work_details?.actual_close_date) && (
                            <div className="text-xs text-green-600 mt-0.5 flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3 flex-shrink-0" />
                              Actual:{" "}
                              {formatDate(item.work_details.actual_start_date)}
                              {" – "}
                              {formatDate(item.work_details.actual_close_date)}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="text-sm space-y-1">
                          <div className="text-gray-900 flex items-center gap-1">
                            <MapPin className="w-3 h-3" />{" "}
                            {item.work_details?.location?.location || "N/A"}
                          </div>
                          {item.work_details?.work_scope && (
                            <div className="text-xs text-gray-600 flex items-center gap-1">
                              <Wrench className="w-3 h-3" />{" "}
                              {item.work_details.work_scope.work_scope}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-4 text-center">
                        <div className="text-sm font-medium text-gray-900">
                          {item.work_details?.quantity}
                        </div>
                        <div className="text-xs text-gray-500">
                          {item.work_details?.uom || "-"}
                        </div>
                      </td>
                      <td className="px-4 py-4 text-right">
                        <div className="text-sm text-gray-900">
                          {formatCurrency(item.unit_price)}
                        </div>
                        {item.work_details?.ppic_price != null && (
                          <div className="text-xs text-gray-500 mt-1">
                            PPIC price:{" "}
                            {formatCurrency(item.work_details.ppic_price)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-4 text-right">
                        <div className="text-sm font-bold text-blue-900">
                          {formatCurrency(item.payment_price)}
                        </div>
                        <div className="text-xs text-gray-500 mt-1">
                          {formatCurrency(item.unit_price)} ×{" "}
                          {item.work_details?.quantity}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-gray-50">
                  <tr>
                    <td
                      colSpan={4}
                      className="px-4 py-4 text-right font-semibold text-gray-900"
                    >
                      Subtotal (Work Details):
                    </td>
                    <td className="px-4 py-4 text-right">
                      <div className="text-base font-bold text-blue-900">
                        {formatCurrency(calculateWorkDetailsTotal())}
                      </div>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Grand Total */}
          <div className="bg-gradient-to-r from-blue-50 to-green-50 rounded-lg shadow-lg p-6">
            <div className="space-y-4">
              {/* Subtotals */}
              <div className="flex justify-between items-center pb-4 border-b border-gray-300">
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">
                    Invoice Breakdown
                  </h3>
                  <p className="text-sm text-gray-600 mt-1">
                    Work Details + General Services
                    {scopeTotals.length > 0 ? " + Scope Totals" : ""}
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-sm text-gray-600 space-y-1">
                    <div className="flex justify-between gap-8">
                      <span className="text-blue-700">Work Details:</span>
                      <span className="font-medium">
                        {formatCurrency(calculateWorkDetailsTotal())}
                      </span>
                    </div>
                    <div className="flex justify-between gap-8">
                      <span className="text-green-700">General Services:</span>
                      <span className="font-medium">
                        {formatCurrency(calculateGeneralServicesTotal())}
                      </span>
                    </div>
                    {scopeTotals.length > 0 && (
                      <div className="flex justify-between gap-8">
                        <span className="text-amber-700">Scope Totals:</span>
                        <span className="font-medium">
                          {formatCurrency(calculateScopeTotalsTotal())}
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
                  {formatCurrency(invoice.total_price_before || 0)}
                </div>
              </div>

              {/* Down payment (New Building) */}
              {Number(invoice.down_payment) > 0 && (
                <div className="bg-white/50 rounded-lg p-4 space-y-2">
                  <div className="flex justify-between items-center text-sm">
                    <span className="text-gray-700">Down Payment (DP)</span>
                    <span className="font-medium text-red-900">
                      - {formatCurrency(Number(invoice.down_payment))}
                    </span>
                  </div>
                  <div className="flex justify-between items-center text-sm font-semibold">
                    <span className="text-gray-900">
                      Subtotal After DP (Before Tax)
                    </span>
                    <span className="text-blue-900">
                      {formatCurrency(
                        (invoice.total_price_before || 0) -
                          Number(invoice.down_payment),
                      )}
                    </span>
                  </div>
                </div>
              )}

              {/* Tax Breakdown */}
              <div className="bg-white/50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between items-center text-sm">
                  <span className="text-gray-700">
                    PPN (11% of Subtotal
                    {Number(invoice.down_payment) > 0 ? ", before DP" : ""})
                    {invoice.ppn_applicable === false && " — Not Applied"}
                  </span>
                  <span className="font-medium text-gray-900">
                    {formatCurrency(invoice.ppn || 0)}
                  </span>
                </div>
                <div className="flex justify-between items-center text-sm">
                  <span className="text-gray-700">
                    PPh 23 (2% of Subtotal
                    {Number(invoice.down_payment) > 0 ? ", before DP" : ""})
                  </span>
                  <span className="font-medium text-gray-900">
                    {formatCurrency(invoice.pph_23 || 0)}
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
                    {Number(invoice.down_payment) > 0
                      ? "Subtotal - DP + PPN - PPh 23"
                      : "Subtotal + PPN - PPh 23"}
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-3xl font-bold text-green-900">
                    {formatCurrency(invoice.total_price_after || 0)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Sidebar - 1 column */}
        <div className="space-y-6">
          {/* Invoice Information */}
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-4">
              Invoice Information
            </h2>
            <div className="space-y-3">
              {invoice.invoice_number && (
                <div>
                  <p className="text-sm text-gray-600">Invoice Number</p>
                  <p className="font-medium text-gray-900">
                    {invoice.invoice_number}
                  </p>
                </div>
              )}
              {invoice.faktur_number && (
                <div>
                  <p className="text-sm text-gray-600">Faktur Number</p>
                  <p className="font-medium text-gray-900">
                    {invoice.faktur_number}
                  </p>
                </div>
              )}
              {invoice.company && (
                <div>
                  <p className="text-sm text-gray-600">Company</p>
                  <p className="font-medium text-gray-900">{invoice.company}</p>
                </div>
              )}
              {invoice.receiver_name && (
                <div>
                  <p className="text-sm text-gray-600">Receiver</p>
                  <p className="font-medium text-gray-900">
                    {invoice.receiver_name}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Important Dates */}
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-4">
              Important Dates
            </h2>
            <div className="space-y-3">
              <div>
                <p className="text-sm text-gray-600">Invoice Date</p>
                <p className="font-medium text-gray-900">
                  {formatDate(invoice.invoice_date || invoice.created_at)}
                </p>
              </div>
              {invoice.bastp_collection_date && (
                <div>
                  <p className="text-sm text-gray-600">BASTP Collection</p>
                  <p className="font-medium text-gray-900">
                    {formatDate(invoice.bastp_collection_date)}
                  </p>
                </div>
              )}
              {invoice.delivery_date && (
                <div>
                  <p className="text-sm text-gray-600">Delivery Date</p>
                  <p className="font-medium text-gray-900">
                    {formatDate(invoice.delivery_date)}
                  </p>
                </div>
              )}
              {invoice.due_date && (
                <div>
                  <p className="text-sm text-gray-600">Due Date</p>
                  <p className="font-medium text-gray-900">
                    {formatDate(invoice.due_date)}
                  </p>
                </div>
              )}
              {invoice.collection_date && (
                <div>
                  <p className="text-sm text-gray-600">Collection Date</p>
                  <p className="font-medium text-gray-900">
                    {formatDate(invoice.collection_date)}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Remarks */}
          {invoice.remarks && (
            <div className="bg-white rounded-lg shadow p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">
                Remarks / Notes
              </h2>
              <p className="text-sm text-gray-700 whitespace-pre-wrap">
                {invoice.remarks}
              </p>
            </div>
          )}

          {/* Created By */}
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-4">
              Created By
            </h2>
            <div className="space-y-1">
              <p className="font-medium text-gray-900">
                {profilesMap[invoice.user_id]?.name || "Unknown"}
              </p>
              <p className="text-sm text-gray-600">
                {profilesMap[invoice.user_id]?.email}
              </p>
              <p className="text-xs text-gray-500 mt-2">
                {formatDate(invoice.created_at)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Print Preview Modal */}
      {showPrintPreview && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-lg max-w-5xl w-full my-8 shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200 sticky top-0 bg-white rounded-t-lg no-print z-10">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <FileText className="w-5 h-5" /> Invoice Print Preview
              </h3>
              <div className="flex gap-2">
                <button
                  onClick={handlePrint}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  <Printer className="w-4 h-4" /> Print
                </button>
                <button
                  onClick={() => setShowPrintPreview(false)}
                  className="text-gray-500 hover:text-gray-700 px-2"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>
            </div>

            {/* Printable Content */}
            <div className="overflow-y-auto max-h-[80vh]">
              <InvoicePrint ref={printRef} invoice={invoice} />
            </div>
          </div>
        </div>
      )}

      {/* Document Viewer Modal */}
      {showDocumentModal && documentUrl && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[90vh] flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <FileText className="w-5 h-5" /> {currentDocumentLabel} -{" "}
                {invoice.bastp?.number}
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
                  download={`${currentDocumentLabel.replace(/\s+/g, "-")}-${invoice.bastp?.number}.pdf`}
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
