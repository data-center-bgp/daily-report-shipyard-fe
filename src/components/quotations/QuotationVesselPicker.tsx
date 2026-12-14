import { useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Search } from "lucide-react";
import { workTypeGroup, WORK_TYPE_GROUP_STYLE } from "../../constants/workTypes";
import type { QuotationWorkOrder } from "../../types/quotation.types";
import {
  QUOTATION_GO_LIVE_DATE,
  describeDeadline,
  formatQuotationDate,
  isDockingWorkType,
  quotationDeadline,
  type DeadlineInfo,
} from "../../utils/quotations";
import Pagination from "../common/Pagination";
import { fieldClass } from "./quotationStatus";

export interface PickerWorkOrder extends QuotationWorkOrder {
  detail_count: number;
}

interface PickerOrder extends PickerWorkOrder {
  deadline: DeadlineInfo | null;
}

interface VesselGroup {
  key: string;
  name: string;
  subtitle: string;
  orders: PickerOrder[];
  urgent: DeadlineInfo | null;
}

const COLLAPSED_COUNT = 4;
// Vessels per page: a card is tall, so a short page keeps the scroll manageable.
const VESSELS_PER_PAGE = 5;

// The work orders that still need a quotation, grouped by vessel: PPIC usually
// thinks "which vessel am I quoting", not "which WO number". Vessels with a
// docking quotation due soonest come first.
export default function QuotationVesselPicker({
  workOrders,
}: {
  workOrders: PickerWorkOrder[];
}) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const listRef = useRef<HTMLDivElement>(null);

  const searching = search.trim() !== "";

  const groups = useMemo<VesselGroup[]>(() => {
    const needle = search.trim().toLowerCase();
    const byVessel = new Map<string, VesselGroup>();

    workOrders.forEach((wo) => {
      const vesselName = wo.vessel?.name ?? "No vessel";
      if (
        needle &&
        !(
          (wo.shipyard_wo_number ?? "").toLowerCase().includes(needle) ||
          (wo.customer_wo_number ?? "").toLowerCase().includes(needle) ||
          vesselName.toLowerCase().includes(needle)
        )
      ) {
        return;
      }
      // Only work orders created since go-live carry the 7-day clock; older
      // ones can still be quoted but are not shown as late.
      const deadline =
        isDockingWorkType(wo.work_type) && wo.created_at >= QUOTATION_GO_LIVE_DATE
          ? quotationDeadline(wo.created_at)
          : null;
      const key = String(wo.vessel?.id ?? 0);
      let group = byVessel.get(key);
      if (!group) {
        group = {
          key,
          name: vesselName,
          subtitle: [wo.vessel?.type, wo.vessel?.company].filter(Boolean).join(" · "),
          orders: [],
          urgent: null,
        };
        byVessel.set(key, group);
      }
      group.orders.push({ ...wo, deadline });
      if (deadline && (!group.urgent || deadline.dueDate < group.urgent.dueDate)) {
        group.urgent = deadline;
      }
    });

    const list = [...byVessel.values()];
    list.forEach((g) =>
      g.orders.sort((a, b) => {
        if (a.deadline && b.deadline) return a.deadline.dueDate.localeCompare(b.deadline.dueDate);
        if (a.deadline) return -1;
        if (b.deadline) return 1;
        return b.created_at.localeCompare(a.created_at);
      }),
    );
    list.sort((a, b) => {
      if (a.urgent && b.urgent) return a.urgent.dueDate.localeCompare(b.urgent.dueDate);
      if (a.urgent) return -1;
      if (b.urgent) return 1;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [workOrders, search]);

  const orderCount = groups.reduce((sum, g) => sum + g.orders.length, 0);
  const overdueCount = groups.reduce(
    (sum, g) => sum + g.orders.filter((o) => o.deadline?.overdue).length,
    0,
  );

  const totalPages = Math.max(1, Math.ceil(groups.length / VESSELS_PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const pageGroups = groups.slice(
    (currentPage - 1) * VESSELS_PER_PAGE,
    currentPage * VESSELS_PER_PAGE,
  );

  // Back to the top of the list, so the new page starts where the eye is.
  const goToPage = (next: number) => {
    setPage(next);
    requestAnimationFrame(() => listRef.current?.scrollIntoView({ block: "start" }));
  };

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-5">
      <form role="search" onSubmit={(e) => e.preventDefault()} className="max-w-xl">
        <label htmlFor={searchId} className="mb-1 block text-sm font-medium text-slate-700">
          Search by vessel or work order
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
            aria-hidden="true"
          />
          <input
            id={searchId}
            type="search"
            placeholder="Vessel name or WO number"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className={`${fieldClass} pl-9`}
          />
        </div>
      </form>

      <p aria-live="polite" className="text-sm text-slate-700">
        <span className="font-semibold tabular-nums text-slate-900">{groups.length}</span>{" "}
        {groups.length === 1 ? "vessel" : "vessels"} with{" "}
        <span className="font-semibold tabular-nums text-slate-900">{orderCount}</span> work{" "}
        {orderCount === 1 ? "order" : "orders"} without a quotation
        {overdueCount > 0 && (
          <span className="font-semibold text-red-800">
            {" "}
            · {overdueCount} docking quotation{overdueCount === 1 ? " is" : "s are"} overdue
          </span>
        )}
      </p>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-12 text-center">
          <p className="text-sm font-medium text-slate-900">No work orders to quote</p>
          <p className="mt-1 text-sm text-slate-600">
            Every recent work order already has a quotation, or nothing matches your search.
          </p>
        </div>
      ) : (
        <div ref={listRef} className="max-w-4xl scroll-mt-4 space-y-5">
          {pageGroups.map((group) => {
            const open = searching || expanded.has(group.key);
            const hidden = open ? 0 : Math.max(0, group.orders.length - COLLAPSED_COUNT);
            const shown = hidden > 0 ? group.orders.slice(0, COLLAPSED_COUNT) : group.orders;
            const headingId = `${searchId}-vessel-${group.key}`;
            return (
              <section
                key={group.key}
                aria-labelledby={headingId}
                className="overflow-hidden rounded-lg border border-blue-950 bg-white"
              >
                <header className="flex items-start justify-between gap-3 bg-blue-950 px-4 py-3 text-white">
                  <div className="min-w-0">
                    <h2 id={headingId} className="break-words text-lg font-bold text-white">
                      {group.name}
                    </h2>
                    {group.subtitle && (
                      <p className="break-words text-sm text-blue-100">{group.subtitle}</p>
                    )}
                  </div>
                  <span className="flex-shrink-0 rounded border border-blue-300 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">
                    {group.orders.length} work {group.orders.length === 1 ? "order" : "orders"}
                  </span>
                </header>

                <ul className="divide-y divide-slate-200">
                  {shown.map((wo) => {
                    const info = (
                      <>
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-sm font-semibold text-slate-900">
                              {wo.shipyard_wo_number || "No WO number"}
                            </span>
                            <span
                              className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${WORK_TYPE_GROUP_STYLE[workTypeGroup(wo.work_type ?? "")]}`}
                            >
                              {wo.work_type || "No type"}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-sm text-slate-600">
                            {wo.detail_count} work detail{wo.detail_count === 1 ? "" : "s"} · created{" "}
                            {formatQuotationDate(wo.created_at)}
                          </span>
                          {wo.deadline && (
                            <span
                              className={`mt-0.5 inline-flex items-center gap-1 text-sm font-medium ${
                                wo.deadline.overdue ? "text-red-800" : "text-slate-800"
                              }`}
                            >
                              {wo.deadline.overdue && (
                                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              Due {formatQuotationDate(wo.deadline.dueDate)} (
                              {describeDeadline(wo.deadline)})
                            </span>
                          )}
                        </span>
                      </>
                    );

                    if (wo.detail_count === 0) {
                      return (
                        <li key={wo.id} className="px-4 py-3">
                          <div className="flex flex-col gap-1">{info}</div>
                          <p className="mt-1 text-sm font-medium text-amber-900">
                            No work details yet. Add them to the work order first.
                          </p>
                        </li>
                      );
                    }
                    return (
                      <li key={wo.id}>
                        <Link
                          to={`/quotations/new?workOrder=${wo.id}`}
                          className="flex min-h-11 items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-800"
                        >
                          {info}
                          <span className="flex-shrink-0 text-sm font-medium text-blue-800">
                            Start quotation
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>

                {group.orders.length > COLLAPSED_COUNT && !searching && (
                  <button
                    type="button"
                    onClick={() => toggle(group.key)}
                    aria-expanded={open}
                    className="flex min-h-11 w-full items-center justify-center border-t border-slate-200 px-4 text-sm font-medium text-blue-800 hover:bg-slate-50"
                  >
                    {open ? "Show fewer" : `Show ${hidden} more work order${hidden === 1 ? "" : "s"}`}
                  </button>
                )}
              </section>
            );
          })}
          <Pagination
            page={currentPage}
            totalItems={groups.length}
            pageSize={VESSELS_PER_PAGE}
            onPageChange={goToPage}
          />
        </div>
      )}
    </div>
  );
}
