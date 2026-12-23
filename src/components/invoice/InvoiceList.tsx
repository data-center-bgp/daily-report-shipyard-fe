import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { supabase } from "../../lib/supabase";
import type {
  Invoice,
  InvoiceListViewState,
  InvoiceReturnTarget,
} from "../../types/invoiceTypes";
import type { BASTPWithDetails } from "../../types/bastp.types";
import { useAuth } from "../../hooks/useAuth";
import {
  DollarSign,
  FileText,
  Plus,
  ArrowRight,
  CheckCircle2,
  Clock,
  X,
  Lock,
  ExternalLink,
  Download,
  FileSpreadsheet,
  Loader,
} from "lucide-react";
import { PageSkeleton } from "../common/Skeleton";

export default function InvoiceList() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isReadOnly } = useAuth();
  // Set when the user comes back from an invoice's details/edit page.
  const restoredView = (
    location.state as { listView?: InvoiceListViewState } | null
  )?.listView;

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [readyBASTPs, setReadyBASTPs] = useState<BASTPWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Filter states
  const [searchTerm, setSearchTerm] = useState(restoredView?.searchTerm ?? "");
  const [viewMode, setViewMode] = useState<"ready-bastp" | "unpaid" | "paid">(
    restoredView?.viewMode ?? "unpaid",
  );

  // Pagination
  const [currentPage, setCurrentPage] = useState(restoredView?.currentPage ?? 1);

  // What an invoice opened from here should send the user back to.
  const returnToList: InvoiceReturnTarget = {
    path: "/invoices",
    state: { listView: { viewMode, currentPage, searchTerm } },
  };
  const itemsPerPage = 10;

  // Document viewer states
  const [viewingDocument, setViewingDocument] = useState(false);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [currentBastpNumber, setCurrentBastpNumber] = useState<string>("");
  const [currentStoragePath, setCurrentStoragePath] = useState<string>("");
  const [currentDocumentLabel, setCurrentDocumentLabel] =
    useState<string>("BASTP Document");

  const fetchInvoices = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const { data, error: fetchError } = await supabase
        .from("invoice_details")
        .select(
          `
          *,
          invoice_bastps (
            bastp_id,
            bastp:bastp_id (
              id,
              number
            )
          ),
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
            bastp_scope_totals (
              id,
              work_scope_id,
              quantity,
              uom,
              unit_price,
              payment_price,
              deleted_at
            ),
            general_services (
              id,
              service_type_id,
              total_days,
              unit_price,
              payment_price,
              remarks,
              service_type:service_type_id (
                id,
                service_name,
                display_order
              )
            )
          ),
          invoice_work_details (
            id,
            work_details_id,
            payment_price,
            work_details:work_details_id (
              id,
              description,
              quantity,
              uom
            )
          )
        `,
        )
        .is("deleted_at", null)
        .order("created_at", { ascending: false });

      if (fetchError) throw fetchError;

      setInvoices(data || []);
    } catch (err) {
      console.error("Error fetching invoices:", err);
      setError(err instanceof Error ? err.message : "Failed to load invoices");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchReadyBASTPs = useCallback(async () => {
    try {
      const { data, error: fetchError } = await supabase
        .from("bastp")
        .select(
          `
          *,
          vessel:vessel_id (
            id,
            name,
            type,
            company
          ),
          bastp_work_details (
            id,
            work_details:work_details_id (
              id,
              description,
              quantity,
              uom,
              location:location_id (
                id,
                location
              )
            )
          )
        `,
        )
        .eq("status", "READY_FOR_INVOICE")
        .eq("is_invoiced", false)
        .is("deleted_at", null)
        .order("date", { ascending: false });

      if (fetchError) throw fetchError;
      setReadyBASTPs(data || []);
    } catch (err) {
      console.error("Error fetching ready BASTPs:", err);
    }
  }, []);

  // Exports every invoice (paid and unpaid, whatever tab or search is showing)
  // plus the BASTPs still waiting to be invoiced, for Finance to filter in Excel. The Excel library is large,
  // so the builder is loaded only on click.
  const handleExportExcel = async () => {
    try {
      setExportingExcel(true);
      setError(null);
      const { buildInvoiceListWorkbook, downloadInvoiceListWorkbook } =
        await import("../../utils/invoiceListExcelExport");
      downloadInvoiceListWorkbook(
        await buildInvoiceListWorkbook(invoices, readyBASTPs),
      );
    } catch (err) {
      console.error("Error exporting invoices to Excel:", err);
      setError(err instanceof Error ? err.message : "Failed to export to Excel");
    } finally {
      setExportingExcel(false);
    }
  };

  useEffect(() => {
    fetchInvoices();
    fetchReadyBASTPs();
  }, [fetchInvoices, fetchReadyBASTPs]);

  // Otherwise a search/filter that narrows the results while on page 2+ can
  // land on an empty page and render the "No invoices found" empty state
  // even though matches exist on page 1.
  // Only when the filter actually changed: on first render this would wipe the
  // page restored from a returning details/edit page.
  const lastFilters = useRef({ searchTerm, viewMode });
  useEffect(() => {
    if (
      lastFilters.current.searchTerm !== searchTerm ||
      lastFilters.current.viewMode !== viewMode
    ) {
      lastFilters.current = { searchTerm, viewMode };
      setCurrentPage(1);
    }
  }, [searchTerm, viewMode]);

  // Filtering
  const filteredInvoices = useMemo(() => {
    // Each tab IS a status filter — "Paid" and "Unpaid" are mutually
    // exclusive sections rather than one combined list with a dropdown.
    let filtered = invoices.filter((inv) =>
      viewMode === "paid" ? inv.payment_status === true : inv.payment_status === false,
    );

    // Search filter
    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase();
      filtered = filtered.filter(
        (inv) =>
          inv.invoice_number?.toLowerCase().includes(searchLower) ||
          inv.faktur_number?.toLowerCase().includes(searchLower) ||
          inv.bastp?.number?.toLowerCase().includes(searchLower) ||
          inv.invoice_bastps?.some((link) =>
            link.bastp?.number?.toLowerCase().includes(searchLower),
          ) ||
          inv.bastp?.vessel?.name?.toLowerCase().includes(searchLower) ||
          inv.bastp?.vessel?.company?.toLowerCase().includes(searchLower),
      );
    }

    return filtered;
  }, [invoices, viewMode, searchTerm]);

  const filteredBASTPs = useMemo(() => {
    if (!searchTerm) return readyBASTPs;

    const searchLower = searchTerm.toLowerCase();
    return readyBASTPs.filter(
      (bastp) =>
        bastp.number?.toLowerCase().includes(searchLower) ||
        bastp.vessel?.name?.toLowerCase().includes(searchLower) ||
        bastp.vessel?.company?.toLowerCase().includes(searchLower),
    );
  }, [readyBASTPs, searchTerm]);

  // Pagination
  const paginatedInvoices = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredInvoices.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredInvoices, currentPage]);

  const totalPages = Math.ceil(filteredInvoices.length / itemsPerPage);

  // Stats
  const stats = useMemo(
    () => ({
      total: invoices.length,
      paid: invoices.filter((inv) => inv.payment_status).length,
      unpaid: invoices.filter((inv) => !inv.payment_status).length,
      ready: readyBASTPs.length,
    }),
    [invoices, readyBASTPs],
  );

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return "-";
    return new Date(dateString).toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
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

  // View document with modal — reused for both the BASTP's own uploaded
  // document and its Form Penawaran, which live in the same storage bucket.
  const handleViewDocument = async (
    storagePath: string | null,
    bastpNumber: string,
    documentLabel: string = "BASTP Document",
  ) => {
    if (!storagePath) {
      setError("No document available");
      return;
    }

    try {
      setViewingDocument(true);
      setError(null);
      setCurrentBastpNumber(bastpNumber);
      setCurrentStoragePath(storagePath);
      setCurrentDocumentLabel(documentLabel);

      // Generate fresh signed URL (valid for 5 minutes)
      const { data, error } = await supabase.storage
        .from("bastp")
        .createSignedUrl(storagePath, 300);

      if (error) throw error;

      // Set document URL and open modal
      setDocumentUrl(data.signedUrl);
      setShowDocumentModal(true);
    } catch (err) {
      console.error("Error accessing document:", err);
      setError("Failed to view document. Please try again.");
    } finally {
      setViewingDocument(false);
    }
  };

  const handleCloseModal = () => {
    setShowDocumentModal(false);
    setDocumentUrl(null);
    setCurrentBastpNumber("");
    setCurrentStoragePath("");
    setCurrentDocumentLabel("BASTP Document");
  };

  // Detect file type
  const getFileType = (storagePath: string | undefined) => {
    if (!storagePath) return "unknown";
    const extension = storagePath.split(".").pop()?.toLowerCase();
    if (["pdf"].includes(extension || "")) return "pdf";
    if (["jpg", "jpeg", "png", "gif"].includes(extension || "")) return "image";
    return "unknown";
  };

  if (loading) {
    return <PageSkeleton label="Loading invoices..." stats={4} tabs={3} filters />;
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">
            Invoice Management
          </h1>
          <p className="text-gray-600 mt-2">
            {isReadOnly
              ? "View invoices from verified BASTP"
              : "Manage invoices from verified BASTP"}
          </p>
        </div>
        <button
          onClick={handleExportExcel}
          disabled={exportingExcel || invoices.length === 0}
          title="Download every invoice (paid and unpaid) as an Excel sheet"
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {exportingExcel ? (
            <Loader className="w-4 h-4 animate-spin" />
          ) : (
            <FileSpreadsheet className="w-4 h-4" />
          )}{" "}
          {exportingExcel ? "Exporting..." : "Export Excel"}
        </button>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <p className="text-red-700">{error}</p>
        </div>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-blue-500">
          <p className="text-xs font-medium text-gray-600">Total Invoices</p>
          <p className="text-2xl font-bold text-gray-900">{stats.total}</p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-green-500">
          <p className="text-xs font-medium text-gray-600">Paid</p>
          <p className="text-2xl font-bold text-gray-900">{stats.paid}</p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-red-500">
          <p className="text-xs font-medium text-gray-600">Unpaid</p>
          <p className="text-2xl font-bold text-gray-900">{stats.unpaid}</p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-orange-500">
          <p className="text-xs font-medium text-gray-600">Ready for Invoice</p>
          <p className="text-2xl font-bold text-gray-900">{stats.ready}</p>
        </div>
      </div>

      {/* View Mode Tabs */}
      <div className="bg-white rounded-lg shadow">
        <div className="border-b border-gray-200">
          <nav className="flex -mb-px overflow-x-auto [&>*]:shrink-0 [&>*]:whitespace-nowrap">
            {!isReadOnly && (
              <button
                onClick={() => setViewMode("ready-bastp")}
                className={`flex items-center gap-2 px-6 py-3 text-sm font-medium border-b-2 transition-colors ${
                  viewMode === "ready-bastp"
                    ? "border-blue-500 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
                }`}
              >
                <FileText className="w-4 h-4" /> Ready for Invoice (
                {stats.ready})
              </button>
            )}
            <button
              onClick={() => setViewMode("unpaid")}
              className={`flex items-center gap-2 px-6 py-3 text-sm font-medium border-b-2 transition-colors ${
                viewMode === "unpaid"
                  ? "border-blue-500 text-blue-600"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
              }`}
            >
              <DollarSign className="w-4 h-4" /> Unpaid ({stats.unpaid})
            </button>
            <button
              onClick={() => setViewMode("paid")}
              className={`flex items-center gap-2 px-6 py-3 text-sm font-medium border-b-2 transition-colors ${
                viewMode === "paid"
                  ? "border-blue-500 text-blue-600"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
              }`}
            >
              <CheckCircle2 className="w-4 h-4" /> Paid ({stats.paid})
            </button>
          </nav>
        </div>

        {/* Filters */}
        <div className="p-4 border-b border-gray-200">
          <input
            type="text"
            placeholder="Search by invoice number, BASTP, vessel..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

        {/* Content */}
        {viewMode === "unpaid" || viewMode === "paid" ? (
          <div className="overflow-x-auto">
            {paginatedInvoices.length > 0 ? (
              <>
                <table className="table-stack min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Invoice Info
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        BASTP & Vessel
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Document
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Dates
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Amount
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Payment
                      </th>
                      <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {paginatedInvoices.map((invoice) => (
                      <tr key={invoice.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4">
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {invoice.invoice_number || (
                                <span className="text-gray-400">
                                  No invoice #
                                </span>
                              )}
                            </div>
                            {invoice.faktur_number && (
                              <div className="text-xs text-gray-500">
                                Faktur: {invoice.faktur_number}
                              </div>
                            )}
                            <div className="text-xs text-gray-500 mt-1">
                              {invoice.invoice_work_details?.length || 0} work
                              detail(s)
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {invoice.bastp?.number}
                            </div>
                            {/* An invoice can cover more than one BASTP */}
                            {(invoice.invoice_bastps || [])
                              .filter((link) => link.bastp_id !== invoice.bastp?.id)
                              .map((link) => (
                                <div
                                  key={link.bastp_id}
                                  className="font-medium text-gray-900"
                                >
                                  {link.bastp?.number}
                                </div>
                              ))}
                            <div className="text-xs text-gray-500">
                              {invoice.bastp?.vessel?.name}
                            </div>
                            <div className="text-xs text-gray-400">
                              {invoice.bastp?.vessel?.company}
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col items-start gap-1.5">
                            {invoice.bastp?.storage_path && (
                              <button
                                onClick={() =>
                                  handleViewDocument(
                                    invoice.bastp?.storage_path || null,
                                    invoice.bastp?.number || "",
                                    "BASTP Document",
                                  )
                                }
                                disabled={viewingDocument}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg hover:bg-blue-100 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <FileText className="w-4 h-4" /> View BASTP
                              </button>
                            )}
                            {invoice.bastp?.form_penawaran_storage_path && (
                              <button
                                onClick={() =>
                                  handleViewDocument(
                                    invoice.bastp?.form_penawaran_storage_path ||
                                      null,
                                    invoice.bastp?.number || "",
                                    "Form Penawaran",
                                  )
                                }
                                disabled={viewingDocument}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-purple-50 text-purple-700 rounded-lg hover:bg-purple-100 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <FileText className="w-4 h-4" /> Form
                                Penawaran
                              </button>
                            )}
                            {!invoice.bastp?.storage_path &&
                              !invoice.bastp?.form_penawaran_storage_path && (
                                <span className="text-xs text-gray-400">
                                  No document
                                </span>
                              )}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm space-y-1">
                            {invoice.due_date && (
                              <div className="text-xs">
                                <span className="text-gray-500">Due:</span>{" "}
                                <span className="font-medium">
                                  {formatDate(invoice.due_date)}
                                </span>
                              </div>
                            )}
                            {invoice.collection_date && (
                              <div className="text-xs text-gray-500">
                                Collected: {formatDate(invoice.collection_date)}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm">
                            <div className="font-bold text-gray-900">
                              {formatCurrency(invoice.total_price_after || 0)}
                            </div>
                            <div className="text-xs text-gray-500 mt-1">
                              After Tax
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col gap-2">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                invoice.payment_status
                                  ? "bg-green-100 text-green-800"
                                  : "bg-red-100 text-red-800"
                              }`}
                            >
                              {invoice.payment_status ? (
                                <>
                                  <CheckCircle2 className="w-3 h-3" /> Paid
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3 h-3" /> Unpaid
                                </>
                              )}
                            </span>
                            {invoice.payment_date && (
                              <div className="text-xs text-gray-500">
                                {formatDate(invoice.payment_date)}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-center">
                          <button
                            onClick={() =>
                              navigate(`/invoices/${invoice.id}`, {
                                state: { from: returnToList },
                              })
                            }
                            className="flex items-center gap-2 text-blue-600 hover:text-blue-800 text-sm font-medium mx-auto"
                          >
                            View Details <ArrowRight className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Pagination */}
                {totalPages > 1 && (
                  <div className="px-6 py-4 border-t border-gray-200 flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
                    <div className="text-sm text-gray-700">
                      Showing {(currentPage - 1) * itemsPerPage + 1} to{" "}
                      {Math.min(
                        currentPage * itemsPerPage,
                        filteredInvoices.length,
                      )}{" "}
                      of {filteredInvoices.length} results
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        onClick={() =>
                          setCurrentPage((p) => Math.max(1, p - 1))
                        }
                        disabled={currentPage === 1}
                        className="px-3 py-1 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Previous
                      </button>
                      <span className="px-3 py-1 text-sm text-gray-700">
                        Page {currentPage} of {totalPages}
                      </span>
                      <button
                        onClick={() =>
                          setCurrentPage((p) => Math.min(totalPages, p + 1))
                        }
                        disabled={currentPage === totalPages}
                        className="px-3 py-1 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-center py-12">
                <DollarSign className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                <p className="text-gray-500 text-lg mb-4">
                  No {viewMode} invoices found
                </p>
              </div>
            )}
          </div>
        ) : (
          /* Ready BASTP Table */
          !isReadOnly && (
            <div className="overflow-x-auto">
              {filteredBASTPs.length > 0 ? (
                <table className="table-stack min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        BASTP Info
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Vessel
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Document
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Dates
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Work Details
                      </th>
                      <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {filteredBASTPs.map((bastp) => (
                      <tr key={bastp.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4">
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {bastp.number}
                            </div>
                            <div className="flex items-center gap-1 text-xs text-green-600 font-medium mt-1">
                              <CheckCircle2 className="w-3 h-3" /> Ready for
                              Invoice
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {bastp.vessel?.name}
                            </div>
                            <div className="text-xs text-gray-500">
                              {bastp.vessel?.type}
                            </div>
                            <div className="text-xs text-gray-400">
                              {bastp.vessel?.company}
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col items-start gap-1.5">
                            {bastp.storage_path && (
                              <button
                                onClick={() =>
                                  handleViewDocument(
                                    bastp.storage_path || null,
                                    bastp.number,
                                    "BASTP Document",
                                  )
                                }
                                disabled={viewingDocument}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg hover:bg-blue-100 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <FileText className="w-4 h-4" /> View BASTP
                              </button>
                            )}
                            {bastp.form_penawaran_storage_path && (
                              <button
                                onClick={() =>
                                  handleViewDocument(
                                    bastp.form_penawaran_storage_path || null,
                                    bastp.number,
                                    "Form Penawaran",
                                  )
                                }
                                disabled={viewingDocument}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-purple-50 text-purple-700 rounded-lg hover:bg-purple-100 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <FileText className="w-4 h-4" /> Form
                                Penawaran
                              </button>
                            )}
                            {!bastp.storage_path &&
                              !bastp.form_penawaran_storage_path && (
                                <span className="text-xs text-gray-400">
                                  No document
                                </span>
                              )}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm space-y-1">
                            <div className="text-xs">
                              <span className="text-gray-500">BASTP:</span>{" "}
                              <span className="font-medium">
                                {formatDate(bastp.date)}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-sm font-medium text-gray-900">
                            {bastp.bastp_work_details?.length || 0} work
                            detail(s)
                          </div>
                        </td>
                        <td className="px-6 py-4 text-center">
                          <button
                            onClick={() =>
                              navigate(`/invoices/create/${bastp.id}`, {
                                state: { from: returnToList },
                              })
                            }
                            className="inline-flex items-center gap-2 bg-green-600 text-white px-4 py-2 rounded-lg hover:bg-green-700 transition-colors text-sm font-medium"
                          >
                            <Plus className="w-4 h-4" /> Create Invoice
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="text-center py-12">
                  <FileText className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                  <p className="text-gray-500 text-lg mb-4">
                    No BASTP ready for invoicing
                  </p>
                  <p className="text-gray-400 text-sm">
                    BASTPs must be verified and have document uploaded
                  </p>
                </div>
              )}
            </div>
          )
        )}
      </div>

      {/* Document Viewer Modal */}
      {showDocumentModal && documentUrl && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-6xl w-full max-h-[90vh] flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <FileText className="w-5 h-5" /> {currentDocumentLabel} -{" "}
                {currentBastpNumber}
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
                    alt="BASTP Document"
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
                  download={`${currentDocumentLabel.replace(/\s+/g, "-")}-${currentBastpNumber}.pdf`}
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
