import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import Pagination from "../common/Pagination";
import type { ReturnTarget } from "../../types/navigation";
import { supabase } from "../../lib/supabase";
import type { BASTPWithDetails, BASTPStatus } from "../../types/bastp.types";
import { useAuth } from "../../hooks/useAuth";
import { isGeneralServicesOnly } from "../../utils/generalServices";
import {
  bastpWorkOrders,
  BASTP_WORK_ORDERS_SELECT,
} from "../../utils/bastpWorkOrders";
import {
  WORK_TYPE_GROUP_STYLE,
  workTypeGroupsOf,
  type WorkTypeGroup,
} from "../../constants/workTypes";
import {
  getLatestVerificationByWorkDetails,
  isApproved,
} from "../../utils/workVerificationStatus";
import {
  Plus,
  AlertTriangle,
  Search,
  BarChart3,
  FileEdit,
  CheckCircle2,
  DollarSign,
  FileCheck,
  FileText,
  Calendar,
  ClipboardList,
} from "lucide-react";
import CompletedWorkDetails from "./CompletedWorkDetails";
import { PageSkeleton } from "../common/Skeleton";

type PageTab = "records" | "completedWork";

const CATEGORIES: WorkTypeGroup[] = ["Docking", "Repair", "New Building"];
const STATUSES: BASTPStatus[] = [
  "DRAFT",
  "VERIFIED",
  "READY_FOR_INVOICE",
  "INVOICED",
];
const BASTPS_PER_PAGE = 15;

export default function BASTP() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isBastpReadOnly, isReadOnly } = useAuth();

  // The list's view (tab, search, filters, page) lives in the address bar, so
  // the browser Back button, a refresh and the page's own Back button all
  // bring the user back to the same view. Edits replace the current history
  // entry instead of adding one per keystroke.
  const [searchParams, setSearchParams] = useSearchParams();
  const pageTab: PageTab =
    searchParams.get("tab") === "completed" ? "completedWork" : "records";
  const searchTerm = searchParams.get("q") ?? "";
  const statusParam = searchParams.get("status") as BASTPStatus | null;
  const statusFilter: BASTPStatus | "ALL" =
    statusParam && STATUSES.includes(statusParam) ? statusParam : "ALL";
  const categoryParam = searchParams.get("category") as WorkTypeGroup | null;
  const categoryFilter: WorkTypeGroup | "ALL" =
    categoryParam && CATEGORIES.includes(categoryParam) ? categoryParam : "ALL";
  const requestedPage = Number.parseInt(searchParams.get("page") ?? "", 10);
  const page = requestedPage > 0 ? requestedPage : 1;

  const updateView = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    Object.entries(changes).forEach(([key, value]) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });
    setSearchParams(next, { replace: true });
  };
  // Changing what is listed always starts again from the first page.
  const setPageTab = (tab: PageTab) =>
    updateView({ tab: tab === "completedWork" ? "completed" : null, page: null });
  const setSearchTerm = (value: string) =>
    updateView({ q: value || null, page: null });
  const setStatusFilter = (value: BASTPStatus | "ALL") =>
    updateView({ status: value === "ALL" ? null : value, page: null });
  const setCategoryFilter = (value: WorkTypeGroup | "ALL") =>
    updateView({ category: value === "ALL" ? null : value, page: null });

  const [bastps, setBastps] = useState<BASTPWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  // What a BASTP opened from here should send the user back to: this same
  // address, with its query.
  const returnToList: ReturnTarget = {
    path: `/bastp${location.search}`,
  };

  const fetchBASTPs = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      // Profiles and BASTPs don't depend on each other — fetch both at once
      // instead of waiting for one before starting the other.
      const [
        { data: allProfiles, error: profilesError },
        { data, error: fetchError },
      ] = await Promise.all([
        supabase.rpc("get_all_profiles"),
        supabase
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
      deleted_at,
      materials_status,
      work_details (
        id,
        description,
        quantity,
        uom,
        cancelled_at,
        work_order (
          id,
          shipyard_wo_number,
          customer_wo_number,
          work_type
        )
      )
    ),
    ${BASTP_WORK_ORDERS_SELECT},
    general_services (
      start_date,
      close_date,
      total_days,
      service_type:service_type_id (
        uom,
        service_code
      )
    )
  `,
          )
          .is("deleted_at", null)
          .order("created_at", { ascending: false }),
      ]);

      if (profilesError) {
        console.error("Error fetching profiles:", profilesError);
      }

      // Create a map for quick lookup
      const profilesMap: Record<
        number,
        { id: number; name: string; email: string }
      > = {};
      if (allProfiles) {
        allProfiles.forEach(
          (profile: { id: number; name: string; email: string }) => {
            profilesMap[profile.id] = profile;
          },
        );
      }

      if (fetchError) throw fetchError;

      // Attach profiles from map, and drop soft-deleted bastp_work_details
      // rows (e.g. a duplicate link removed by a data-cleanup pass) — left
      // in, a stale DRAFT row from a since-removed duplicate would block the
      // VERIFIED -> READY_FOR_INVOICE check below forever, since it has no
      // way to ever become SUBMITTED again. Matches the same cleanup
      // BASTPDetails.tsx already does for its own copy of this data.
      const bastpsWithProfiles = (data || []).map((bastp) => ({
        ...bastp,
        bastp_work_details: (bastp.bastp_work_details || []).filter(
          (bwd: { deleted_at: string | null }) => !bwd.deleted_at,
        ),
        profiles: bastp.user_id ? profilesMap[bastp.user_id] : undefined,
      }));

      setBastps(bastpsWithProfiles);
    } catch (err) {
      console.error("Error fetching BASTPs:", err);
      setError(err instanceof Error ? err.message : "Failed to load BASTPs");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBASTPs();
  }, [fetchBASTPs]);

  // --- AUTO UPDATE STATUS ---
  useEffect(() => {
    // MANAGER is view-only: another role's visit does the promotion instead.
    if (!isReadOnly && !loading && bastps.length > 0) {
      bastps.forEach(async (bastp) => {
        // A general-services-only BASTP has no work details, so there is
        // nothing to verify and no materials to submit: it goes straight to
        // VERIFIED, then straight on to READY_FOR_INVOICE. (The Form Penawaran
        // upload is optional and no longer part of this gate.)
        const isGeneralServicesOnlyBastp =
          (bastp.bastp_work_details ?? []).length === 0 &&
          isGeneralServicesOnly(
            (bastp.general_services ?? []).map((gs) => gs.service_type?.uom),
          );

        if (isGeneralServicesOnlyBastp && bastp.status === "DRAFT") {
          await supabase
            .from("bastp")
            .update({ status: "VERIFIED" })
            .eq("id", bastp.id);
          fetchBASTPs();
          return;
        }

        if (isGeneralServicesOnlyBastp && bastp.status === "VERIFIED") {
          await supabase
            .from("bastp")
            .update({
              status: "READY_FOR_INVOICE",
              ready_for_invoice_date: new Date().toISOString(),
            })
            .eq("id", bastp.id);
          fetchBASTPs();
          return;
        }

        // 1. Check if all work details are verified -> VERIFIED
        if (
          bastp.status === "DRAFT" &&
          bastp.bastp_work_details &&
          bastp.bastp_work_details.length > 0
        ) {
          const workDetailIds = (bastp.bastp_work_details ?? [])
            .map((bwd: any) => bwd.work_details?.id)
            .filter(Boolean);

          if (workDetailIds.length === 0) return;

          // Cancelled work details never get verified — don't let them
          // block this BASTP from being promoted to VERIFIED.
          const cancelledIds = new Set(
            (bastp.bastp_work_details ?? [])
              .filter((bwd: any) => bwd.work_details?.cancelled_at)
              .map((bwd: any) => bwd.work_details?.id),
          );

          const { data: verifications, error } = await supabase
            .from("work_verification")
            .select("work_details_id, status, created_at")
            .in("work_details_id", workDetailIds)
            .is("deleted_at", null);

          if (!error) {
            const latestByWorkDetails = getLatestVerificationByWorkDetails(
              verifications || [],
            );
            const allVerified = workDetailIds.every(
              (id) =>
                cancelledIds.has(id) || isApproved(latestByWorkDetails.get(id)),
            );
            if (allVerified) {
              await supabase
                .from("bastp")
                .update({ status: "VERIFIED" })
                .eq("id", bastp.id);
              fetchBASTPs();
              return;
            }
          }
        }

        // 2. If every non-cancelled work detail has its materials submitted,
        // status VERIFIED -> READY_FOR_INVOICE. The Form Penawaran is
        // optional and does not gate this.
        if (
          bastp.status === "VERIFIED" &&
          bastp.bastp_work_details &&
          bastp.bastp_work_details.length > 0
        ) {
          const relevantDetails = (bastp.bastp_work_details ?? []).filter(
            (bwd: any) => !bwd.work_details?.cancelled_at,
          );
          const allMaterialsSubmitted =
            relevantDetails.length > 0 &&
            relevantDetails.every(
              (bwd: any) => bwd.materials_status === "SUBMITTED",
            );

          if (allMaterialsSubmitted) {
            await supabase
              .from("bastp")
              .update({
                status: "READY_FOR_INVOICE",
                ready_for_invoice_date: new Date().toISOString(),
              })
              .eq("id", bastp.id);
            fetchBASTPs();
          }
        }

        // 3. If invoice created for this BASTP -> INVOICED
        // Check if there's an invoice with this bastp_id
        if (bastp.status === "READY_FOR_INVOICE") {
          const { data: invoices, error: invoiceError } = await supabase
            .from("invoice_details")
            .select("id")
            .eq("bastp_id", bastp.id)
            .is("deleted_at", null)
            .limit(1);

          if (!invoiceError && invoices && invoices.length > 0) {
            await supabase
              .from("bastp")
              .update({ status: "INVOICED" })
              .eq("id", bastp.id);
            fetchBASTPs();
          }
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bastps, loading]);
  // --- END AUTO UPDATE ---

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  };

  const getStatusBadge = (status: BASTPStatus) => {
    const statusConfig = {
      DRAFT: {
        bg: "bg-gray-100",
        text: "text-gray-700",
        icon: <FileEdit className="w-3 h-3" />,
      },
      VERIFIED: {
        bg: "bg-blue-100",
        text: "text-blue-700",
        icon: <CheckCircle2 className="w-3 h-3" />,
      },
      READY_FOR_INVOICE: {
        bg: "bg-green-100",
        text: "text-green-700",
        icon: <DollarSign className="w-3 h-3" />,
      },
      INVOICED: {
        bg: "bg-emerald-100",
        text: "text-emerald-700",
        icon: <FileCheck className="w-3 h-3" />,
      },
    };

    const config = statusConfig[status];
    return (
      <span
        className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium ${config.bg} ${config.text}`}
      >
        {config.icon} {status.replace(/_/g, " ")}
      </span>
    );
  };

  // The kinds of work behind each BASTP, from its work orders (those of its
  // work details, or the one a BASTP without work details was made for).
  // Nothing is stored: old BASTPs fall into a category the same way.
  const categoriesById = useMemo(() => {
    const map = new Map<number, WorkTypeGroup[]>();
    bastps.forEach((b) => {
      map.set(
        b.id,
        workTypeGroupsOf(bastpWorkOrders(b).map((wo) => wo.work_type)),
      );
    });
    return map;
  }, [bastps]);

  const matchesStatusAndSearch = (bastp: BASTPWithDetails) => {
    const statusMatch = statusFilter === "ALL" || bastp.status === statusFilter;
    if (!statusMatch) return false;

    if (!searchTerm) return true;

    const searchLower = searchTerm.toLowerCase();
    return (
      bastp.number?.toLowerCase().includes(searchLower) ||
      bastp.vessel?.name?.toLowerCase().includes(searchLower) ||
      bastp.vessel?.company?.toLowerCase().includes(searchLower)
    );
  };

  const hasCategory = (bastp: BASTPWithDetails, category: WorkTypeGroup) =>
    (categoriesById.get(bastp.id) ?? []).includes(category);

  const filteredBASTPs = bastps.filter(
    (bastp) =>
      matchesStatusAndSearch(bastp) &&
      (categoryFilter === "ALL" || hasCategory(bastp, categoryFilter)),
  );

  const totalPages = Math.max(
    1,
    Math.ceil(filteredBASTPs.length / BASTPS_PER_PAGE),
  );
  // A page number from the address that no longer exists (a shorter list)
  // falls back to the last page.
  const currentPage = Math.min(page, totalPages);
  const pagedBASTPs = filteredBASTPs.slice(
    (currentPage - 1) * BASTPS_PER_PAGE,
    currentPage * BASTPS_PER_PAGE,
  );
  const goToPage = (next: number) => {
    updateView({ page: next > 1 ? String(next) : null });
    requestAnimationFrame(() =>
      tableRef.current?.scrollIntoView({ block: "start" }),
    );
  };

  // The number on a category chip is the number of rows it will show, with the
  // status and search filters applied.
  const searched = bastps.filter(matchesStatusAndSearch);
  const categoryCounts: Record<WorkTypeGroup | "ALL", number> = {
    ALL: searched.length,
    Docking: searched.filter((b) => hasCategory(b, "Docking")).length,
    Repair: searched.filter((b) => hasCategory(b, "Repair")).length,
    "New Building": searched.filter((b) => hasCategory(b, "New Building")).length,
  };
  const hasMixed = bastps.some((b) => (categoriesById.get(b.id) ?? []).length > 1);

  const statusCounts = {
    ALL: bastps.length,
    DRAFT: bastps.filter((b) => b.status === "DRAFT").length,
    VERIFIED: bastps.filter((b) => b.status === "VERIFIED").length,
    READY_FOR_INVOICE: bastps.filter((b) => b.status === "READY_FOR_INVOICE")
      .length,
    INVOICED: bastps.filter((b) => b.status === "INVOICED").length,
  };

  if (loading) {
    return <PageSkeleton label="Loading BASTPs..." action pageTabs={2} stats={5} filters />;
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">BASTP Management</h1>
          <p className="text-gray-600 mt-2">
            Berita Acara Serah Terima Pekerjaan (Work Handover Minutes)
          </p>
        </div>

        {!isBastpReadOnly && (
          <button
            onClick={() =>
              navigate("/bastp/create", { state: { from: returnToList } })
            }
            className="bg-gradient-to-r from-blue-500 to-indigo-600 text-white px-6 py-3 rounded-lg hover:from-blue-600 hover:to-indigo-700 transition-all duration-200 flex items-center gap-2 shadow-lg"
          >
            <Plus className="w-5 h-5" /> Create BASTP
          </button>
        )}
      </div>

      {/* Error Message */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="flex items-center">
            <AlertTriangle className="w-5 h-5 text-red-600 mr-2" />
            <p className="text-red-700 font-medium">{error}</p>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-gray-200">
        <nav className="flex gap-6 overflow-x-auto [&>*]:shrink-0 [&>*]:whitespace-nowrap">
          <button
            onClick={() => setPageTab("records")}
            className={`flex items-center gap-2 pb-3 border-b-2 text-sm font-medium transition-colors ${
              pageTab === "records"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            <FileText className="w-4 h-4" /> BASTP Records
          </button>
          <button
            onClick={() => setPageTab("completedWork")}
            className={`flex items-center gap-2 pb-3 border-b-2 text-sm font-medium transition-colors ${
              pageTab === "completedWork"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            <ClipboardList className="w-4 h-4" /> Completed Work Details
          </button>
        </nav>
      </div>

      {pageTab === "completedWork" && (
        <CompletedWorkDetails returnTo={returnToList} />
      )}

      {pageTab === "records" && (
        <>
      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 sm:gap-4 [&>*:last-child:nth-child(odd)]:col-span-2 md:[&>*:last-child:nth-child(odd)]:col-span-1">
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-gray-500">
          <p className="text-xs font-medium text-gray-600">Total</p>
          <p className="text-2xl font-bold text-gray-900">{statusCounts.ALL}</p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-gray-400">
          <p className="text-xs font-medium text-gray-600">Draft</p>
          <p className="text-2xl font-bold text-gray-900">
            {statusCounts.DRAFT}
          </p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-blue-500">
          <p className="text-xs font-medium text-gray-600">Verified</p>
          <p className="text-2xl font-bold text-gray-900">
            {statusCounts.VERIFIED}
          </p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-green-500">
          <p className="text-xs font-medium text-gray-600">Ready for Invoice</p>
          <p className="text-2xl font-bold text-gray-900">
            {statusCounts.READY_FOR_INVOICE}
          </p>
        </div>
        <div className="bg-white p-3 sm:p-4 rounded-lg shadow border-l-4 border-emerald-500">
          <p className="text-xs font-medium text-gray-600">Invoiced</p>
          <p className="text-2xl font-bold text-gray-900">
            {statusCounts.INVOICED}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg shadow p-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
              <Search className="w-4 h-4" /> Search
            </label>
            <input
              type="text"
              placeholder="Search by BASTP number, vessel name..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
              <BarChart3 className="w-4 h-4" /> Status Filter
            </label>
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as BASTPStatus | "ALL")
              }
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="ALL">All Status</option>
              <option value="DRAFT">Draft</option>
              <option value="VERIFIED">Verified</option>
              <option value="READY_FOR_INVOICE">Ready for Invoice</option>
              <option value="INVOICED">Invoiced</option>
            </select>
          </div>
        </div>

        <div className="mt-4">
          <p
            id="bastp-category-label"
            className="text-sm font-medium text-gray-700 mb-2"
          >
            Category
          </p>
          <div
            role="group"
            aria-labelledby="bastp-category-label"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                { key: "ALL", label: "All" },
                ...CATEGORIES.map((c) => ({ key: c, label: c })),
              ] as { key: WorkTypeGroup | "ALL"; label: string }[]
            ).map((chip) => (
              <button
                key={chip.key}
                type="button"
                aria-pressed={categoryFilter === chip.key}
                onClick={() => setCategoryFilter(chip.key)}
                className={`inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors sm:min-h-10 ${
                  categoryFilter === chip.key
                    ? "border-blue-950 bg-blue-950 text-white"
                    : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                {chip.label}
                <span
                  className={`tabular-nums ${
                    categoryFilter === chip.key ? "text-blue-100" : "text-slate-600"
                  }`}
                >
                  {categoryCounts[chip.key]}
                </span>
              </button>
            ))}
          </div>
          {hasMixed && (
            <p className="mt-2 text-xs text-gray-600">
              A BASTP with work of two kinds is counted under both.
            </p>
          )}
        </div>
      </div>

      {/* BASTP Table */}
      <div
        ref={tableRef}
        className="scroll-mt-4 bg-white rounded-lg shadow overflow-hidden"
      >
        {filteredBASTPs.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="table-stack min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    BASTP Number
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Vessel
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Category
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Date
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Work Details
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Created By
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {pagedBASTPs.map((bastp) => (
                  <tr key={bastp.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-gray-900">
                        {bastp.number}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="text-sm font-medium text-gray-900">
                        {bastp.vessel?.name}
                      </div>
                      <div className="text-sm text-gray-500">
                        {bastp.vessel?.type} • {bastp.vessel?.company}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {(categoriesById.get(bastp.id) ?? []).length === 0 ? (
                        <span className="text-sm text-gray-400">-</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {(categoriesById.get(bastp.id) ?? []).map((c) => (
                            <span
                              key={c}
                              className={`px-2 py-1 text-xs font-medium rounded ${WORK_TYPE_GROUP_STYLE[c]}`}
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {formatDate(bastp.date)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="px-2 py-1 bg-blue-100 text-blue-800 text-xs font-medium rounded">
                        {bastp.total_work_details} items
                      </span>
                      {(bastp.bastp_work_orders ?? [])
                        .filter((link) => !link.deleted_at && link.work_order)
                        .map((link) => (
                          <div
                            key={link.id}
                            className="text-xs text-gray-500 mt-1"
                          >
                            WO: {link.work_order?.shipyard_wo_number}
                          </div>
                        ))}
                      {bastp.general_services &&
                        bastp.general_services.length > 0 && (
                          <div className="text-xs text-gray-500 mt-1">
                            {(() => {
                              const services = bastp.general_services;
                              // A ton-based supply date, or a one-date milestone
                              // (Keel Laying, Launching), isn't part of the
                              // docking period, so it shouldn't stretch it.
                              const dates = services
                                .filter(
                                  (s: any) =>
                                    s.start_date &&
                                    s.close_date &&
                                    s.service_type?.uom !== "ton" &&
                                    s.service_type?.uom !== "date",
                                )
                                .flatMap((s: any) => [
                                  new Date(s.start_date),
                                  new Date(s.close_date),
                                ]);

                              if (dates.length === 0) return null;

                              const minDate = new Date(
                                Math.min(...dates.map((d) => d.getTime())),
                              );
                              const maxDate = new Date(
                                Math.max(...dates.map((d) => d.getTime())),
                              );

                              return (
                                <span className="flex items-center gap-1">
                                  <Calendar className="w-3 h-3" />
                                  {minDate.toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                  })}{" "}
                                  -{" "}
                                  {maxDate.toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                  })}
                                </span>
                              );
                            })()}
                          </div>
                        )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1.5">
                        {getStatusBadge(bastp.status)}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {bastp.profiles?.name || "Unknown"}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium space-x-2">
                      <button
                        onClick={() =>
                          navigate(`/bastp/${bastp.id}`, {
                            state: { from: returnToList },
                          })
                        }
                        className="text-blue-600 hover:text-blue-900"
                      >
                        View
                      </button>
                      {!isBastpReadOnly && (
                        <button
                          onClick={() =>
                            navigate(`/bastp/edit/${bastp.id}`, {
                              state: { from: returnToList },
                            })
                          }
                          className="text-indigo-600 hover:text-indigo-900"
                        >
                          Edit
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-center py-12">
            <FileText className="w-16 h-16 text-gray-400 mx-auto mb-4" />
            <p className="text-gray-500 text-lg">No BASTPs found</p>
            {!isBastpReadOnly && (
              <button
                onClick={() =>
              navigate("/bastp/create", { state: { from: returnToList } })
            }
                className="mt-4 text-blue-600 hover:text-blue-800"
              >
                Create your first BASTP
              </button>
            )}
          </div>
        )}
      </div>
      <Pagination
        page={currentPage}
        totalItems={filteredBASTPs.length}
        pageSize={BASTPS_PER_PAGE}
        onPageChange={goToPage}
      />
        </>
      )}
    </div>
  );
}
