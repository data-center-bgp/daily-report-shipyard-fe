import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, ClipboardList, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../hooks/useAuth";
import { PageSkeleton } from "../common/Skeleton";
import Pagination from "../common/Pagination";
import DeleteQuotationDialog, { type DeletableQuotation } from "./DeleteQuotationDialog";
import {
  QUOTATION_STATUS,
  QUOTATION_STATUS_ORDER,
  fieldClass,
  primaryButton,
  secondaryButton,
} from "./quotationStatus";
import { workTypeGroup, WORK_TYPE_GROUP_STYLE } from "../../constants/workTypes";
import type { QuotationStatus } from "../../types/quotation.types";
import {
  QUOTATION_GO_LIVE_DATE,
  describeDeadline,
  formatQuotationDate,
  formatRupiah,
  holidayDataCovers,
  isDockingWorkType,
  quotationDeadline,
  revisionLabel,
  type DeadlineInfo,
} from "../../utils/quotations";

const PAGE_SIZE = 20;
const PAGE_SHELL = "mx-auto w-full max-w-[96rem] px-4 py-5 sm:px-6 lg:px-8 lg:py-8";

interface ListRow {
  id: number;
  revision_no: number;
  status: QuotationStatus;
  quotation_number: string | null;
  quotation_date: string | null;
  updated_at: string | null;
  work_order: {
    shipyard_wo_number: string;
    work_type: string;
    vessel: { name: string } | null;
  } | null;
  author: { name: string | null } | null;
  quotation_lines: { total_price: number | null; unit_price: number | null }[] | null;
}

interface WaitingRow {
  id: number;
  shipyard_wo_number: string;
  work_type: string;
  created_at: string;
  vessel: { name: string } | null;
  work_details: { id: number }[] | null;
  deadline: DeadlineInfo | null;
}

export default function QuotationsList() {
  const [rows, setRows] = useState<ListRow[]>([]);
  const [waiting, setWaiting] = useState<WaitingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<QuotationStatus | "">("");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<DeletableQuotation | null>(null);

  const navigate = useNavigate();
  const location = useLocation();
  const searchId = useId();
  const { profile } = useAuth();
  const isEditor = profile?.role === "PPIC" || profile?.role === "MASTER";
  // Finance only ever sees issued quotations (the database enforces it), so
  // there is nothing "waiting" for it to chase from here.
  const seesWaiting = profile?.role !== "FINANCE";

  const fetchAll = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const { data, error: listError } = await supabase
        .from("quotations")
        .select(
          `id, revision_no, status, quotation_number, quotation_date, updated_at,
          work_order:work_order_id ( shipyard_wo_number, work_type, vessel:vessel_id ( name ) ),
          author:user_id ( name ),
          quotation_lines ( total_price, unit_price )`,
        )
        .is("deleted_at", null)
        .is("quotation_lines.deleted_at", null)
        .order("created_at", { ascending: false });
      if (listError) throw listError;
      const list = (data as unknown as ListRow[]) ?? [];
      setRows(list);

      if (seesWaiting) {
        const { data: wos, error: woError } = await supabase
          .from("work_order")
          .select(
            `id, shipyard_wo_number, work_type, created_at,
            vessel:vessel_id ( name ),
            work_details ( id )`,
          )
          .is("deleted_at", null)
          .is("work_details.deleted_at", null)
          .is("work_details.cancelled_at", null)
          .gte("created_at", QUOTATION_GO_LIVE_DATE)
          .order("created_at", { ascending: false });
        if (woError) throw woError;

        const { data: active, error: activeError } = await supabase
          .from("quotations")
          .select("work_order_id")
          .is("deleted_at", null)
          .neq("status", "SUPERSEDED");
        if (activeError) throw activeError;
        const hasQuotation = new Set((active ?? []).map((q) => q.work_order_id as number));

        const pending = ((wos ?? []) as unknown as WaitingRow[])
          .filter((wo) => !hasQuotation.has(wo.id))
          .map((wo) => ({
            ...wo,
            deadline: isDockingWorkType(wo.work_type) ? quotationDeadline(wo.created_at) : null,
          }));
        pending.sort((a, b) => {
          if (a.deadline && b.deadline) return a.deadline.dueDate.localeCompare(b.deadline.dueDate);
          if (a.deadline) return -1;
          if (b.deadline) return 1;
          return b.created_at.localeCompare(a.created_at);
        });
        setWaiting(pending);
      }
    } catch (err) {
      console.error("Error fetching quotations:", err);
      setError(err instanceof Error ? err.message : "Failed to load quotations");
    } finally {
      setLoading(false);
    }
  }, [seesWaiting]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    const state = location.state as { message?: string } | null;
    if (state?.message) {
      setMessage(state.message);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location, navigate]);

  const searched = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      (q) =>
        (q.quotation_number ?? "").toLowerCase().includes(needle) ||
        (q.work_order?.shipyard_wo_number ?? "").toLowerCase().includes(needle) ||
        (q.work_order?.vessel?.name ?? "").toLowerCase().includes(needle),
    );
  }, [rows, search]);

  const counts = useMemo(() => {
    const c: Record<QuotationStatus, number> = { DRAFT: 0, ISSUED: 0, SUPERSEDED: 0 };
    searched.forEach((q) => {
      c[q.status] += 1;
    });
    return c;
  }, [searched]);

  const filtered = useMemo(
    () =>
      statusFilter
        ? searched.filter((q) => q.status === statusFilter)
        : searched.filter((q) => q.status !== "SUPERSEDED"),
    [searched, statusFilter],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const overdue = waiting.filter((w) => w.deadline?.overdue).length;
  const dockingWaiting = waiting.filter((w) => w.deadline).length;
  const holidaysMissing = waiting.some(
    (w) => w.deadline && !holidayDataCovers(w.deadline.dueDate),
  );

  if (loading) {
    return (
      <div className={PAGE_SHELL}>
        <PageSkeleton label="Loading quotations..." padding="none" action filters rows={6} columns={5} />
      </div>
    );
  }

  if (error) {
    return (
      <div className={PAGE_SHELL}>
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-red-300 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm text-red-900">
            <span className="font-semibold">Quotations could not load.</span> {error}
          </p>
          <button type="button" onClick={fetchAll} className={secondaryButton}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`${PAGE_SHELL} space-y-6`}>
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">Quotations</h1>
          <p className="mt-1 text-sm text-slate-600 sm:text-base">
            PPIC&apos;s estimated price for each work detail. Finance compares it with the real price.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={fetchAll} className={secondaryButton}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </button>
          {isEditor && (
            <Link to="/quotations/new" className={primaryButton}>
              <Plus className="h-4 w-4" aria-hidden="true" /> New quotation
            </Link>
          )}
        </div>
      </header>

      {message && (
        <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm font-medium text-emerald-900">
          {message}
        </div>
      )}

      {seesWaiting && (
        <section aria-label="Work orders waiting for a quotation" className="space-y-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Waiting for a quotation{" "}
                <span className="tabular-nums text-slate-600">({waiting.length})</span>
              </h2>
              <p className="text-sm text-slate-600">
                Work orders created since {formatQuotationDate(QUOTATION_GO_LIVE_DATE)} with no
                quotation yet. Docking ones are due 7 working days after the work order is created.
              </p>
            </div>
            {dockingWaiting > 0 && (
              <p
                className={`text-sm font-semibold ${overdue > 0 ? "text-red-800" : "text-slate-800"}`}
              >
                {overdue > 0
                  ? `${overdue} docking quotation${overdue === 1 ? " is" : "s are"} overdue`
                  : "No docking quotation is overdue"}
              </p>
            )}
          </div>

          {holidaysMissing && (
            <div role="alert" className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
              <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-800" aria-hidden="true" />
              <p className="text-sm text-amber-950">
                The national holiday list has no dates for this year, so the deadlines count
                holidays as working days. Add the year to <code>src/utils/indonesianHolidays.ts</code>.
              </p>
            </div>
          )}

          {waiting.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-600">
              Every recent work order has a quotation.
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="relative overflow-x-auto">
                <table className="table-stack min-w-full divide-y divide-slate-200">
                  <caption className="sr-only">Work orders waiting for a quotation, most urgent first</caption>
                  <thead className="bg-slate-50">
                    <tr>
                      {["Work order", "Vessel", "Type", "Created", "Quotation due", ""].map((heading, i) => (
                        <th
                          key={heading || i}
                          scope="col"
                          className="px-4 py-3 text-left text-sm font-semibold text-slate-700"
                        >
                          {heading || <span className="sr-only">Action</span>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {waiting.slice(0, 15).map((wo) => (
                      <tr key={wo.id}>
                        <td data-label="Work order" className="px-4 py-3 text-sm font-semibold text-slate-900">
                          {wo.shipyard_wo_number || "No WO number"}
                          <div className="text-xs font-normal text-slate-600">
                            {wo.work_details?.length ?? 0} work detail
                            {(wo.work_details?.length ?? 0) === 1 ? "" : "s"}
                          </div>
                        </td>
                        <td data-label="Vessel" className="px-4 py-3 text-sm text-slate-900">
                          {wo.vessel?.name ?? "-"}
                        </td>
                        <td data-label="Type" className="px-4 py-3">
                          <span
                            className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${WORK_TYPE_GROUP_STYLE[workTypeGroup(wo.work_type ?? "")]}`}
                          >
                            {wo.work_type || "No type"}
                          </span>
                        </td>
                        <td data-label="Created" className="whitespace-nowrap px-4 py-3 text-sm text-slate-700">
                          {formatQuotationDate(wo.created_at)}
                        </td>
                        <td data-label="Quotation due" className="px-4 py-3 text-sm">
                          {wo.deadline ? (
                            <>
                              <div className="text-slate-900">{formatQuotationDate(wo.deadline.dueDate)}</div>
                              <div
                                className={`inline-flex items-center gap-1 font-medium ${
                                  wo.deadline.overdue ? "text-red-800" : "text-slate-700"
                                }`}
                              >
                                {wo.deadline.overdue && (
                                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                {describeDeadline(wo.deadline)}
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-600">No deadline</span>
                          )}
                        </td>
                        <td data-label="Action" className="px-4 py-3">
                          {isEditor && (
                            <Link
                              to={`/quotations/new?workOrder=${wo.id}`}
                              className={secondaryButton}
                            >
                              Start quotation
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {waiting.length > 15 && (
                <p className="border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
                  Showing the 15 most urgent of {waiting.length}.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      <section aria-label="Quotations" className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">All quotations</h2>
        <form role="search" onSubmit={(e) => e.preventDefault()} className="max-w-xl">
          <label htmlFor={searchId} className="mb-1 block text-sm font-medium text-slate-700">
            Search quotations
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="search"
              placeholder="Number, work order or vessel"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className={`${fieldClass} pl-9`}
            />
          </div>
        </form>

        <div role="group" aria-label="Filter by quotation status" className="flex flex-wrap gap-2">
          {[
            { key: "" as const, label: "Current", count: counts.DRAFT + counts.ISSUED },
            ...QUOTATION_STATUS_ORDER.map((key) => ({
              key,
              label: key === "SUPERSEDED" ? "Replaced" : QUOTATION_STATUS[key].label,
              count: counts[key],
            })),
          ].map((chip) => (
            <button
              key={chip.key || "current"}
              type="button"
              aria-pressed={statusFilter === chip.key}
              onClick={() => {
                setStatusFilter(chip.key);
                setPage(1);
              }}
              className={`inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors sm:min-h-10 ${
                statusFilter === chip.key
                  ? "border-blue-950 bg-blue-950 text-white"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              {chip.label}
              <span className={`tabular-nums ${statusFilter === chip.key ? "text-blue-100" : "text-slate-600"}`}>
                {chip.count}
              </span>
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-12 text-center">
            <ClipboardList className="mx-auto h-8 w-8 text-slate-500" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-slate-900">No quotations to show</p>
            <p className="mt-1 text-sm text-slate-600">
              {rows.length === 0
                ? "A quotation lists the estimated price of each work detail of a work order."
                : "Try a different search, or another status."}
            </p>
            {rows.length === 0 && isEditor && (
              <Link to="/quotations/new" className={`mt-4 ${primaryButton}`}>
                <Plus className="h-4 w-4" aria-hidden="true" /> Start the first quotation
              </Link>
            )}
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="relative overflow-x-auto">
              <table className="table-stack min-w-full divide-y divide-slate-200">
                <caption className="sr-only">Quotations, newest first</caption>
                <thead className="bg-slate-50">
                  <tr>
                    {[
                      "Quotation",
                      "Work order",
                      "Vessel",
                      "Date",
                      "Status",
                      "Total (Rp)",
                      "Prepared by",
                      ...(isEditor ? [""] : []),
                    ].map((heading, i) => (
                      <th
                        key={heading || i}
                        scope="col"
                        className="px-4 py-3 text-left text-sm font-semibold text-slate-700"
                      >
                        {heading || <span className="sr-only">Actions</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {pageRows.map((q) => {
                    const badge = QUOTATION_STATUS[q.status];
                    const sum = (q.quotation_lines ?? []).reduce((s, l) => s + (l.total_price ?? 0), 0);
                    const priced = (q.quotation_lines ?? []).filter((l) => l.unit_price !== null).length;
                    const lineCount = q.quotation_lines?.length ?? 0;
                    return (
                      <tr
                        key={q.id}
                        onClick={() => navigate(`/quotations/${q.id}`)}
                        className="cursor-pointer transition-colors hover:bg-slate-50"
                      >
                        <td data-label="Quotation" className="px-4 py-3">
                          <Link
                            to={`/quotations/${q.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className="flex min-h-11 items-center rounded text-sm font-semibold text-blue-800 hover:underline md:inline-block md:min-h-0"
                          >
                            {q.quotation_number || "No number yet"}
                            {revisionLabel(q.revision_no) ? ` (${revisionLabel(q.revision_no)})` : ""}
                          </Link>
                        </td>
                        <td data-label="Work order" className="px-4 py-3 text-sm text-slate-900">
                          {q.work_order?.shipyard_wo_number ?? "-"}
                        </td>
                        <td data-label="Vessel" className="px-4 py-3 text-sm text-slate-900">
                          {q.work_order?.vessel?.name ?? "-"}
                        </td>
                        <td data-label="Date" className="whitespace-nowrap px-4 py-3 text-sm text-slate-700">
                          {formatQuotationDate(q.quotation_date)}
                        </td>
                        <td data-label="Status" className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium ${badge.className}`}
                          >
                            <badge.Icon className="h-3.5 w-3.5" aria-hidden="true" />
                            {badge.label}
                          </span>
                        </td>
                        <td data-label="Total (Rp)" className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-slate-900">
                          {formatRupiah(sum)}
                          <div className="text-xs text-slate-600">
                            {priced} of {lineCount} priced
                          </div>
                        </td>
                        <td data-label="Prepared by" className="px-4 py-3 text-sm text-slate-700">
                          {q.author?.name ?? "-"}
                        </td>
                        {isEditor && (
                          <td data-label="Actions" className="px-4 py-3">
                            {q.status === "DRAFT" && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setToDelete({
                                    id: q.id,
                                    revision_no: q.revision_no,
                                    quotation_number: q.quotation_number,
                                    workOrderNumber: q.work_order?.shipyard_wo_number ?? null,
                                    vesselName: q.work_order?.vessel?.name ?? null,
                                  });
                                }}
                                aria-label={`Delete draft ${q.quotation_number || `#${q.id}`}`}
                                className={secondaryButton}
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <Pagination
          page={currentPage}
          totalItems={filtered.length}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
        />
      </section>

      {toDelete && (
        <DeleteQuotationDialog
          quotation={toDelete}
          onClose={() => setToDelete(null)}
          onDeleted={(restoredId) => {
            setToDelete(null);
            setMessage(
              restoredId
                ? "Revision draft deleted. The issued quotation is current again."
                : "Draft deleted. The work order is back in Waiting for a quotation.",
            );
            fetchAll();
          }}
        />
      )}
    </div>
  );
}
