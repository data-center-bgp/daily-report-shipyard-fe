import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, FilePlus2, Search } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../hooks/useAuth";
import { ActivityLogService } from "../../services/activityLogService";
import { PageSkeleton } from "../common/Skeleton";
import { workTypeGroup, WORK_TYPE_GROUP_STYLE } from "../../constants/workTypes";
import {
  EMPTY_QUOTATION_HEADER,
  type QuotationHeaderFields,
  type QuotationWorkOrder,
} from "../../types/quotation.types";
import {
  DEFAULT_QUOTATION_TERMS,
  formatQuotationDate,
  isDockingWorkType,
  localIsoDate,
  quotationDeadline,
  describeDeadline,
} from "../../utils/quotations";
import { fieldClass, primaryButton, secondaryButton } from "./quotationStatus";

const PAGE_SHELL = "mx-auto w-full max-w-[96rem] px-4 py-5 sm:px-6 lg:px-8 lg:py-8";

const WO_SELECT = `
  id, shipyard_wo_number, customer_wo_number, work_type, created_at,
  vessel:vessel_id ( id, name, type, company )
`;

// The header copied from the vessel's last quotation, so PPIC does not retype
// the owner, address and vessel details every time. The notes are not copied:
// every quotation starts from the standard notes.
async function loadPrefill(vesselId: number | null): Promise<Partial<QuotationHeaderFields>> {
  if (!vesselId) return {};
  const fields =
    "vessel_class, year_built, length_overall, breadth_moulded, depth_moulded, owner_name, owner_address, attn, mobile, phone, email, cc, place";
  const { data } = await supabase
    .from("quotations")
    .select(`${fields}, work_order:work_order_id!inner ( vessel_id )`)
    .eq("work_order.vessel_id", vesselId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  return (data?.[0] as unknown as Partial<QuotationHeaderFields> | undefined) ?? {};
}

export default function QuotationNew() {
  const [params] = useSearchParams();
  const workOrderId = Number(params.get("workOrder")) || null;
  const navigate = useNavigate();
  const { profile } = useAuth();
  const searchId = useId();
  // Only PPIC and MASTER start quotations. The database refuses everyone else,
  // so the picker is not offered to them at all.
  const canCreate = profile?.role === "PPIC" || profile?.role === "MASTER";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [candidates, setCandidates] = useState<QuotationWorkOrder[]>([]);
  const [selected, setSelected] = useState<QuotationWorkOrder | null>(null);
  const [detailCount, setDetailCount] = useState<number | null>(null);
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    if (!canCreate) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);

      const { data: existing, error: existingError } = await supabase
        .from("quotations")
        .select("id, work_order_id, status")
        .is("deleted_at", null)
        .neq("status", "SUPERSEDED");
      if (existingError) throw existingError;
      const taken = new Set((existing ?? []).map((q) => q.work_order_id as number));

      if (workOrderId) {
        if (taken.has(workOrderId)) {
          const found = existing?.find((q) => q.work_order_id === workOrderId);
          if (found) {
            navigate(`/quotations/${found.id}`, { replace: true });
            return;
          }
        }
        const { data, error: woError } = await supabase
          .from("work_order")
          .select(WO_SELECT)
          .eq("id", workOrderId)
          .is("deleted_at", null)
          .single();
        if (woError) throw woError;
        setSelected(data as unknown as QuotationWorkOrder);
        const { count } = await supabase
          .from("work_details")
          .select("id", { count: "exact", head: true })
          .eq("work_order_id", workOrderId)
          .is("deleted_at", null)
          .is("cancelled_at", null);
        setDetailCount(count ?? 0);
      } else {
        const { data, error: listError } = await supabase
          .from("work_order")
          .select(WO_SELECT)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(400);
        if (listError) throw listError;
        setCandidates(
          ((data ?? []) as unknown as QuotationWorkOrder[]).filter((wo) => !taken.has(wo.id)),
        );
      }
    } catch (err) {
      console.error("Error loading work orders for a quotation:", err);
      setError(err instanceof Error ? err.message : "Failed to load work orders");
    } finally {
      setLoading(false);
    }
  }, [workOrderId, navigate, canCreate]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return candidates;
    return candidates.filter(
      (wo) =>
        wo.shipyard_wo_number.toLowerCase().includes(needle) ||
        (wo.customer_wo_number ?? "").toLowerCase().includes(needle) ||
        (wo.vessel?.name ?? "").toLowerCase().includes(needle),
    );
  }, [candidates, search]);

  const createDraft = async () => {
    if (!selected || !profile) return;
    setCreating(true);
    setError(null);
    try {
      const prefill = await loadPrefill(selected.vessel?.id ?? null);
      const header: QuotationHeaderFields = {
        ...EMPTY_QUOTATION_HEADER,
        quotation_date: localIsoDate(new Date()),
        type_of_work: selected.work_type,
        owner_name: selected.vessel?.company ?? "",
        terms: DEFAULT_QUOTATION_TERMS,
      };
      (Object.keys(prefill) as (keyof QuotationHeaderFields)[]).forEach((key) => {
        const value = prefill[key];
        if (typeof value === "string" && value !== "") header[key] = value;
      });

      const { data: created, error: createError } = await supabase
        .from("quotations")
        .insert({
          work_order_id: selected.id,
          user_id: profile.id,
          updated_by: profile.id,
          quotation_number: null,
          quotation_date: header.quotation_date,
          place: header.place || null,
          type_of_work: header.type_of_work || null,
          vessel_class: header.vessel_class || null,
          year_built: header.year_built || null,
          length_overall: header.length_overall || null,
          breadth_moulded: header.breadth_moulded || null,
          depth_moulded: header.depth_moulded || null,
          owner_name: header.owner_name || null,
          owner_address: header.owner_address || null,
          attn: header.attn || null,
          mobile: header.mobile || null,
          phone: header.phone || null,
          email: header.email || null,
          cc: header.cc || null,
          terms: header.terms || null,
        })
        .select("id")
        .single();
      if (createError) throw createError;

      const { data: details, error: detailsError } = await supabase
        .from("work_details")
        .select("id, description, quantity, uom")
        .eq("work_order_id", selected.id)
        .is("deleted_at", null)
        .is("cancelled_at", null)
        .order("id", { ascending: true });
      if (detailsError) throw detailsError;

      const rows = (details ?? []).map((wd, index) => ({
        quotation_id: created.id,
        work_details_id: wd.id,
        description: wd.description,
        quantity: wd.quantity,
        uom: wd.uom,
        sort_order: index,
        updated_by: profile.id,
      }));
      for (let i = 0; i < rows.length; i += 200) {
        const { error: lineError } = await supabase
          .from("quotation_lines")
          .insert(rows.slice(i, i + 200));
        if (lineError) throw lineError;
      }

      await ActivityLogService.logActivity({
        action: "create",
        tableName: "quotations",
        recordId: created.id,
        newData: { work_order_id: selected.id, lines: rows.length },
        description: `Started a quotation for WO ${selected.shipyard_wo_number} (${rows.length} work details)`,
      });

      navigate(`/quotations/${created.id}`, {
        state: { message: "Quotation draft created. Enter the price of each work detail." },
      });
    } catch (err) {
      console.error("Error creating quotation:", err);
      setError(err instanceof Error ? err.message : "Failed to create the quotation");
      setCreating(false);
    }
  };

  if (loading) {
    return (
      <div className={PAGE_SHELL}>
        <PageSkeleton label="Loading work orders..." padding="none" rows={6} columns={4} />
      </div>
    );
  }

  const back = (
    <Link
      to="/quotations"
      className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-blue-800 hover:underline"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Quotations
    </Link>
  );

  if (!canCreate) {
    return (
      <div className={`${PAGE_SHELL} space-y-4`}>
        {back}
        <div role="status" className="rounded-lg border border-slate-300 bg-white p-4 text-sm text-slate-800">
          <span className="font-semibold">Only PPIC and MASTER can start a quotation.</span> You can
          open the quotations that have been issued from the Quotations page.
        </div>
      </div>
    );
  }

  const errorBanner = error && (
    <div
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900"
    >
      <span className="font-semibold">Something went wrong.</span> {error}
    </div>
  );

  if (workOrderId && selected) {
    const docking = isDockingWorkType(selected.work_type);
    const deadline = docking ? quotationDeadline(selected.created_at) : null;
    return (
      <div className={`${PAGE_SHELL} space-y-6`}>
        {back}
        <header>
          <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">New quotation</h1>
          <p className="mt-1 text-sm text-slate-600 sm:text-base">
            A draft is created with one line for each work detail of this work order.
          </p>
        </header>
        {errorBanner}
        <section
          aria-label="Selected work order"
          className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 sm:p-6"
        >
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-slate-600">Work order</dt>
              <dd className="font-semibold text-slate-900">{selected.shipyard_wo_number}</dd>
            </div>
            <div>
              <dt className="text-slate-600">Vessel</dt>
              <dd className="font-semibold text-slate-900">{selected.vessel?.name ?? "-"}</dd>
            </div>
            <div>
              <dt className="text-slate-600">Type of work</dt>
              <dd>
                <span
                  className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${WORK_TYPE_GROUP_STYLE[workTypeGroup(selected.work_type)]}`}
                >
                  {selected.work_type}
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Work details</dt>
              <dd className="font-semibold tabular-nums text-slate-900">{detailCount ?? 0}</dd>
            </div>
          </dl>
          {deadline && (
            <p className="text-sm text-slate-700">
              Docking quotations are due 7 working days after the work order is created:{" "}
              <span className="font-semibold">
                {formatQuotationDate(deadline.dueDate)} ({describeDeadline(deadline)})
              </span>
              .
            </p>
          )}
          {detailCount === 0 && (
            <p className="text-sm font-medium text-amber-900">
              This work order has no active work details yet. Add them first, then start the
              quotation.
            </p>
          )}
        </section>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={createDraft}
            disabled={creating || detailCount === 0}
            className={primaryButton}
          >
            <FilePlus2 className="h-4 w-4" aria-hidden="true" />
            {creating ? "Creating..." : "Create the draft"}
          </button>
          <Link to="/quotations/new" className={secondaryButton}>
            Choose another work order
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className={`${PAGE_SHELL} space-y-6`}>
      {back}
      <header>
        <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">New quotation</h1>
        <p className="mt-1 text-sm text-slate-600 sm:text-base">
          Choose the work order to quote. Work orders that already have a quotation are not
          listed.
        </p>
      </header>
      {errorBanner}
      <form role="search" onSubmit={(e) => e.preventDefault()} className="max-w-xl">
        <label htmlFor={searchId} className="mb-1 block text-sm font-medium text-slate-700">
          Search work orders
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
            aria-hidden="true"
          />
          <input
            id={searchId}
            type="search"
            placeholder="WO number or vessel"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${fieldClass} pl-9`}
          />
        </div>
      </form>
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-12 text-center">
          <p className="text-sm font-medium text-slate-900">No work orders to quote</p>
          <p className="mt-1 text-sm text-slate-600">
            Every recent work order already has a quotation, or nothing matches your search.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
          {filtered.slice(0, 60).map((wo) => (
            <li key={wo.id}>
              <Link
                to={`/quotations/new?workOrder=${wo.id}`}
                className="flex min-h-11 flex-col gap-1 px-4 py-3 hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between"
              >
                <span>
                  <span className="block text-sm font-semibold text-blue-800">
                    {wo.shipyard_wo_number}
                  </span>
                  <span className="block text-sm text-slate-700">{wo.vessel?.name ?? "No vessel"}</span>
                </span>
                <span className="text-sm text-slate-600">
                  {wo.work_type} · created {formatQuotationDate(wo.created_at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {filtered.length > 60 && (
        <p className="text-sm text-slate-600">Showing the first 60. Search to narrow the list.</p>
      )}
    </div>
  );
}
