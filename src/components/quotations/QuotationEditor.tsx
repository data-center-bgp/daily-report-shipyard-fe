import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useReactToPrint } from "react-to-print";
import {
  AlertTriangle,
  ArrowLeft,
  Calculator,
  CheckCircle2,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../hooks/useAuth";
import { ActivityLogService } from "../../services/activityLogService";
import { PageSkeleton } from "../common/Skeleton";
import QuotationPrint from "./QuotationPrint";
import QuotationPriceHelper from "./QuotationPriceHelper";
import QuotationAddServiceDialog, { type NewServiceLine } from "./QuotationAddServiceDialog";
import { iconButton } from "../common/ledgerUi";
import DeleteQuotationDialog from "./DeleteQuotationDialog";
import {
  QUOTATION_STATUS,
  dangerButton,
  fieldClass,
  primaryButton,
  secondaryButton,
} from "./quotationStatus";
import type {
  GeneralServiceType,
  PriceHelperState,
  QuotationHeaderFields,
  QuotationLine,
  QuotationRow,
} from "../../types/quotation.types";
import {
  EMPTY_PRICE_HELPER,
  QUOTATION_UOM_SUGGESTIONS,
  describeDeadline,
  formatQuantity,
  formatQuotationDate,
  formatRupiah,
  isDockingWorkType,
  lineTotal,
  quotationDeadline,
  revisionLabel,
} from "../../utils/quotations";

const PAGE_SHELL = "mx-auto w-full max-w-[96rem] px-4 py-5 sm:px-6 lg:px-8 lg:py-8";

const HEADER_KEYS: (keyof QuotationHeaderFields)[] = [
  "quotation_number",
  "quotation_date",
  "place",
  "dock_time",
  "type_of_work",
  "vessel_class",
  "year_built",
  "length_overall",
  "breadth_moulded",
  "depth_moulded",
  "owner_name",
  "owner_address",
  "attn",
  "mobile",
  "phone",
  "email",
  "cc",
  "terms",
];

const headerFrom = (q: QuotationRow): QuotationHeaderFields => {
  const out = {} as QuotationHeaderFields;
  HEADER_KEYS.forEach((key) => {
    out[key] = (q[key] as string | null | undefined) ?? "";
  });
  return out;
};

interface LineEdit {
  description: string;
  quantity: string;
  uom: string;
  unit_price: string;
  remarks: string;
}

const priceText = (n: number | null) => (n === null ? "" : String(n));
const quantityText = priceText;
const toPrice = (text: string): number | null => {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
// A volume is typed the same way as a price: blank means not set.
const toQuantity = toPrice;
// Something was typed that is not a number of 0 or more.
const isBadNumber = (text: string) => text.trim() !== "" && toPrice(text) === null;
const toUom = (text: string): string | null => (text.trim() === "" ? null : text.trim());

function Field({
  label,
  htmlFor,
  children,
  wide = false,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2 lg:col-span-3" : ""}>
      <label htmlFor={htmlFor} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </label>
      {children}
    </div>
  );
}

export default function QuotationEditor() {
  const { quotationId } = useParams();
  const id = Number(quotationId);
  const navigate = useNavigate();
  const location = useLocation();
  const { profile } = useAuth();
  const printRef = useRef<HTMLDivElement>(null);

  const [quotation, setQuotation] = useState<QuotationRow | null>(null);
  const [lines, setLines] = useState<QuotationLine[]>([]);
  const [header, setHeader] = useState<QuotationHeaderFields | null>(null);
  const [savedHeader, setSavedHeader] = useState<QuotationHeaderFields | null>(null);
  const [edits, setEdits] = useState<Record<number, LineEdit>>({});
  // The line whose price calculator is open, and the figures last typed for
  // each line so reopening it brings them back. Never saved.
  const [helperLineId, setHelperLineId] = useState<number | null>(null);
  const helperMemory = useRef<Record<number, PriceHelperState>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<null | "save" | "issue" | "revise" | "sync">(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showPrint, setShowPrint] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [serviceTypes, setServiceTypes] = useState<GeneralServiceType[]>([]);
  const [showAddService, setShowAddService] = useState(false);
  const [addingService, setAddingService] = useState(false);

  const isEditor = profile?.role === "PPIC" || profile?.role === "MASTER";
  const editable = isEditor && quotation?.status === "DRAFT";

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const { data: q, error: qError } = await supabase
        .from("quotations")
        .select(
          `*,
          work_order:work_order_id ( id, shipyard_wo_number, customer_wo_number, work_type, created_at,
            vessel:vessel_id ( id, name, type, company ) ),
          author:user_id ( name ),
          editor:updated_by ( name )`,
        )
        .eq("id", id)
        .is("deleted_at", null)
        .single();
      if (qError) throw qError;

      const { data: l, error: lError } = await supabase
        .from("quotation_lines")
        .select(
          `id, quotation_id, work_details_id, service_type_id, description, quantity, uom, unit_price, total_price, remarks, sort_order,
          work_detail:work_details_id ( id, description, quantity, uom, cancelled_at, deleted_at ),
          service_type:service_type_id ( id, service_name )`,
        )
        .eq("quotation_id", id)
        .is("deleted_at", null)
        .order("sort_order", { ascending: true })
        .order("id", { ascending: true });
      if (lError) throw lError;

      const row = q as unknown as QuotationRow;
      setQuotation(row);
      setLines((l ?? []) as unknown as QuotationLine[]);
      const h = headerFrom(row);
      setHeader(h);
      setSavedHeader(h);
      setEdits({});
    } catch (err) {
      console.error("Error loading quotation:", err);
      setError(err instanceof Error ? err.message : "Failed to load the quotation");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    supabase
      .from("general_service_types")
      .select("id, service_name, uom")
      .order("display_order", { ascending: true })
      .then(({ data }) => setServiceTypes((data ?? []) as GeneralServiceType[]));
  }, []);

  useEffect(() => {
    const state = location.state as { message?: string } | null;
    if (state?.message) {
      setMessage(state.message);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location, navigate]);

  useEffect(() => {
    if (!showPrint) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowPrint(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showPrint]);

  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: `Quotation-${quotation?.quotation_number || id}`,
    pageStyle: `
      @page { size: A4; margin: 0; }
      @media print {
        body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .no-print { display: none !important; }
      }
    `,
  });

  const headerDirty = useMemo(
    () => !!header && !!savedHeader && JSON.stringify(header) !== JSON.stringify(savedHeader),
    [header, savedHeader],
  );
  const dirty = headerDirty || Object.keys(edits).length > 0;

  const lineValues = useMemo(
    () =>
      lines.map((line) => {
        const edit = edits[line.id];
        const description =
          edit && line.service_type_id !== null && edit.description.trim() !== ""
            ? edit.description.trim()
            : line.description;
        const quantity = edit ? toQuantity(edit.quantity) : line.quantity;
        const uom = edit ? toUom(edit.uom) : line.uom;
        const unit_price = edit ? toPrice(edit.unit_price) : line.unit_price;
        const remarks = edit ? edit.remarks : (line.remarks ?? "");
        return { ...line, description, quantity, uom, unit_price, remarks: remarks === "" ? null : remarks };
      }),
    [lines, edits],
  );

  const total = lineValues.reduce((sum, l) => sum + lineTotal(l.quantity, l.unit_price), 0);
  const pricedCount = lineValues.filter((l) => l.unit_price !== null).length;
  // A price with no volume adds nothing to the total, which is easy to miss.
  const unsizedCount = lineValues.filter(
    (l) => l.unit_price !== null && !(l.quantity !== null && l.quantity > 0),
  ).length;
  const helperIndex = helperLineId === null ? -1 : lines.findIndex((l) => l.id === helperLineId);
  const cancelledLines = lines.filter(
    (l) => l.work_detail && (l.work_detail.cancelled_at || l.work_detail.deleted_at),
  );

  const setField = (key: keyof QuotationHeaderFields, value: string) =>
    setHeader((h) => (h ? { ...h, [key]: value } : h));

  const setLineEdit = (line: QuotationLine, patch: Partial<LineEdit>) =>
    setEdits((prev) => {
      const current = prev[line.id] ?? {
        description: line.description,
        quantity: quantityText(line.quantity),
        uom: line.uom ?? "",
        unit_price: priceText(line.unit_price),
        remarks: line.remarks ?? "",
      };
      return { ...prev, [line.id]: { ...current, ...patch } };
    });

  const describeError = (err: unknown) => {
    const text = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
    if (text.includes("quotations_number_uq")) {
      return "That quotation number is already used by another quotation.";
    }
    return text;
  };

  const saveAll = async (): Promise<boolean> => {
    if (!quotation || !header || !profile) return false;
    setBusy("save");
    setError(null);
    try {
      const badLine = Object.entries(edits).find(
        ([, edit]) => isBadNumber(edit.quantity) || isBadNumber(edit.unit_price),
      );
      if (badLine) {
        const position = lines.findIndex((l) => l.id === Number(badLine[0])) + 1;
        throw new Error(`Line ${position}: volume and price must be numbers of 0 or more.`);
      }
      const blankService = Object.entries(edits).find(
        ([lineId, edit]) =>
          edit.description.trim() === "" && lines.find((l) => l.id === Number(lineId))?.service_type_id != null,
      );
      if (blankService) {
        const position = lines.findIndex((l) => l.id === Number(blankService[0])) + 1;
        throw new Error(`Line ${position}: write what is being quoted.`);
      }
      if (headerDirty) {
        const payload: Record<string, string | null> = {};
        HEADER_KEYS.forEach((key) => {
          const value = header[key].trim();
          payload[key] = value === "" ? null : value;
        });
        const { error: updateError } = await supabase
          .from("quotations")
          .update({ ...payload, updated_by: profile.id })
          .eq("id", quotation.id);
        if (updateError) throw updateError;
      }

      const changed = Object.entries(edits);
      for (let i = 0; i < changed.length; i += 15) {
        const batch = changed.slice(i, i + 15);
        const results = await Promise.all(
          batch.map(([lineId, edit]) =>
            supabase
              .from("quotation_lines")
              .update({
                // Only a general service line's wording is PPIC's to change; a
                // work detail line keeps what the work detail said.
                ...(lines.find((l) => l.id === Number(lineId))?.service_type_id != null
                  ? { description: edit.description.trim() }
                  : {}),
                quantity: toQuantity(edit.quantity),
                uom: toUom(edit.uom),
                unit_price: toPrice(edit.unit_price),
                remarks: edit.remarks.trim() === "" ? null : edit.remarks.trim(),
                updated_by: profile.id,
              })
              .eq("id", Number(lineId)),
          ),
        );
        const failed = results.find((r) => r.error);
        if (failed?.error) throw failed.error;
      }

      if (headerDirty || changed.length > 0) {
        await supabase.from("quotations").update({ updated_by: profile.id }).eq("id", quotation.id);
        await ActivityLogService.logActivity({
          action: "update",
          tableName: "quotations",
          recordId: quotation.id,
          description: `Saved quotation ${header.quotation_number || `#${quotation.id}`}${
            changed.length > 0
              ? `: ${changed.length} line${changed.length === 1 ? "" : "s"} changed (volume, unit or price)`
              : headerDirty
                ? ": document details changed"
                : ""
          }`,
        });
      }
      await load();
      setMessage("Saved.");
      return true;
    } catch (err) {
      console.error("Error saving quotation:", err);
      setError(describeError(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const issue = async () => {
    if (!quotation) return;
    if (dirty && !(await saveAll())) return;
    setBusy("issue");
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc("issue_quotation", {
        p_quotation_id: quotation.id,
      });
      if (rpcError) throw rpcError;
      await ActivityLogService.logActivity({
        action: "update",
        tableName: "quotations",
        recordId: quotation.id,
        description: `Issued quotation ${header?.quotation_number ?? `#${quotation.id}`}`,
      });
      await load();
      setMessage("Quotation issued. It is now locked.");
    } catch (err) {
      console.error("Error issuing quotation:", err);
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const revise = async () => {
    if (!quotation) return;
    setBusy("revise");
    setError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc("revise_quotation", {
        p_quotation_id: quotation.id,
      });
      if (rpcError) throw rpcError;
      await ActivityLogService.logActivity({
        action: "update",
        tableName: "quotations",
        recordId: quotation.id,
        description: `Started revision ${quotation.revision_no + 1} of quotation ${quotation.quotation_number ?? `#${quotation.id}`}`,
      });
      // The page stays mounted on the new revision, so release the buttons here.
      setBusy(null);
      navigate(`/quotations/${data as number}`, {
        state: { message: "New revision created as a draft. Work details cancelled since were left out." },
      });
    } catch (err) {
      console.error("Error creating revision:", err);
      setError(describeError(err));
      setBusy(null);
    }
  };

  // Lines for work details added to the work order after the draft was made.
  const syncWorkDetails = async () => {
    if (!quotation || !profile) return;
    setBusy("sync");
    setError(null);
    try {
      const { data: details, error: detailsError } = await supabase
        .from("work_details")
        .select("id, description, quantity, uom")
        .eq("work_order_id", quotation.work_order_id)
        .is("deleted_at", null)
        .is("cancelled_at", null)
        .order("id", { ascending: true });
      if (detailsError) throw detailsError;
      const have = new Set(lines.map((l) => l.work_details_id));
      const missing = (details ?? []).filter((wd) => !have.has(wd.id));
      if (missing.length === 0) {
        setMessage("The quotation already lists every active work detail.");
        return;
      }
      const start = lines.reduce((max, l) => Math.max(max, l.sort_order), -1) + 1;
      const rows = missing.map((wd, index) => ({
        quotation_id: quotation.id,
        work_details_id: wd.id,
        description: wd.description,
        quantity: wd.quantity,
        uom: wd.uom,
        sort_order: start + index,
        updated_by: profile.id,
      }));
      for (let i = 0; i < rows.length; i += 200) {
        const { error: insertError } = await supabase
          .from("quotation_lines")
          .insert(rows.slice(i, i + 200));
        if (insertError) throw insertError;
      }
      await load();
      setMessage(`${rows.length} work detail${rows.length === 1 ? "" : "s"} added.`);
    } catch (err) {
      console.error("Error adding work details:", err);
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const addService = async (line: NewServiceLine) => {
    if (!quotation || !profile) return;
    setAddingService(true);
    setError(null);
    try {
      const { error: insertError } = await supabase.from("quotation_lines").insert({
        quotation_id: quotation.id,
        work_details_id: null,
        service_type_id: line.service_type_id,
        description: line.description,
        quantity: line.quantity,
        uom: line.uom,
        sort_order: lines.reduce((max, l) => Math.max(max, l.sort_order), -1) + 1,
        updated_by: profile.id,
      });
      if (insertError) throw insertError;
      await ActivityLogService.logActivity({
        action: "update",
        tableName: "quotations",
        recordId: quotation.id,
        description: `Added general service "${line.description}" to quotation ${quotation.quotation_number ?? `#${quotation.id}`}`,
      });
      setShowAddService(false);
      await load();
      setMessage("General service added. Type its price on the line.");
    } catch (err) {
      console.error("Error adding the general service:", err);
      setError(describeError(err));
    } finally {
      setAddingService(false);
    }
  };

  const removeLine = async (line: QuotationLine) => {
    if (!profile) return;
    setError(null);
    const { error: removeError } = await supabase
      .from("quotation_lines")
      .update({ deleted_at: new Date().toISOString(), updated_by: profile.id })
      .eq("id", line.id);
    if (removeError) {
      setError(describeError(removeError));
      return;
    }
    await load();
  };

  if (loading && !quotation) {
    return (
      <div className={PAGE_SHELL}>
        <PageSkeleton label="Loading quotation..." padding="none" rows={8} columns={5} />
      </div>
    );
  }

  if (!quotation || !header) {
    return (
      <div className={`${PAGE_SHELL} space-y-4`}>
        <Link
          to="/quotations"
          className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-blue-800 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Quotations
        </Link>
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          <span className="font-semibold">This quotation could not be opened.</span>{" "}
          {error ?? "It may not exist, or you may not have access to it."}
        </div>
      </div>
    );
  }

  const status = QUOTATION_STATUS[quotation.status];
  const workOrder = quotation.work_order;
  const docking = isDockingWorkType(workOrder?.work_type);
  // The 7-day clock belongs to the first version: a revision is made after
  // that one was already issued.
  const deadline =
    docking && workOrder && quotation.status === "DRAFT" && quotation.revision_no === 0
      ? quotationDeadline(workOrder.created_at)
      : null;
  const rev = revisionLabel(quotation.revision_no);
  const workIndices = lines.map((l, i) => (l.service_type_id === null ? i : -1)).filter((i) => i >= 0);
  const generalIndices = lines.map((l, i) => (l.service_type_id !== null ? i : -1)).filter((i) => i >= 0);

  const renderTable = (
    indices: number[],
    opts: { caption: string; firstHeading: string; emptyText: string; totalLabel: string },
  ) => (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="relative overflow-x-auto">
            <table className="table-stack min-w-full divide-y divide-slate-200">
              <caption className="sr-only">{opts.caption}</caption>
              <thead className="bg-slate-50">
                <tr>
                  {["No", opts.firstHeading, "Volume", "Unit", "Price per unit (Rp)", "Total (Rp)", "Remark"].map(
                    (heading) => (
                      <th
                        key={heading}
                        scope="col"
                        className="px-3 py-3 text-left text-sm font-semibold text-slate-700"
                      >
                        {heading}
                      </th>
                    ),
                  )}
                  {editable && (
                    <th scope="col" className="px-3 py-3 text-left text-sm font-semibold text-slate-700">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {indices.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-600">
                      {opts.emptyText}
                    </td>
                  </tr>
                )}
                {indices.map((index) => {
                  const line = lineValues[index];
                  const original = lines[index];
                  const cancelled =
                    original.work_detail &&
                    (original.work_detail.cancelled_at || original.work_detail.deleted_at);
                  const changed =
                    original.work_detail &&
                    !cancelled &&
                    original.work_detail.description !== original.description;
                  // The volume and unit are PPIC's own estimate, so they may differ
                  // from the work detail on purpose; show it quietly, not as a warning.
                  const differsFromWorkDetail =
                    original.work_detail &&
                    !cancelled &&
                    (Number(original.work_detail.quantity ?? 0) !== Number(line.quantity ?? 0) ||
                      (original.work_detail.uom ?? "") !== (line.uom ?? ""));
                  const edit = edits[original.id];
                  return (
                    <tr key={original.id} className={cancelled ? "bg-amber-50" : ""}>
                      <td data-label="No" className="px-3 py-2 text-sm tabular-nums text-slate-700">
                        {index + 1}
                      </td>
                      <td data-label={opts.firstHeading} className="px-3 py-2 text-sm text-slate-900 max-md:col-span-2">
                        {original.service_type_id !== null && editable ? (
                          <input
                            aria-label={`Description for line ${index + 1}`}
                            maxLength={300}
                            className={`${fieldClass} min-w-0 md:min-w-[14rem]`}
                            value={edit ? edit.description : original.description}
                            onChange={(e) => setLineEdit(original, { description: e.target.value })}
                          />
                        ) : (
                          original.description
                        )}
                        {original.service_type_id !== null && (
                          <div className="mt-1 text-xs text-slate-600">
                            {original.service_type?.service_name ?? "General service"}
                          </div>
                        )}
                        {cancelled && (
                          <div className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            Cancelled after this was written
                          </div>
                        )}
                        {changed && (
                          <div className="mt-1 text-xs text-slate-600">
                            The work detail was reworded since: now “{original.work_detail?.description}”
                          </div>
                        )}
                      </td>
                      <td data-label="Volume" className="px-3 py-2 text-sm text-slate-900">
                        {editable ? (
                          <>
                            <input
                              type="number"
                              inputMode="decimal"
                              min={0}
                              step="any"
                              aria-label={`Volume for line ${index + 1}`}
                              className={`${fieldClass} min-w-0 text-right tabular-nums md:w-28 md:min-w-[6rem]`}
                              value={edit ? edit.quantity : quantityText(original.quantity)}
                              onChange={(e) => setLineEdit(original, { quantity: e.target.value })}
                            />
                            {differsFromWorkDetail && (
                              <div className="mt-1 text-xs text-slate-600">
                                Work detail: {formatQuantity(original.work_detail?.quantity)}{" "}
                                {original.work_detail?.uom ?? ""}
                              </div>
                            )}
                          </>
                        ) : (
                          <span className="whitespace-nowrap tabular-nums">
                            {formatQuantity(original.quantity)}
                          </span>
                        )}
                      </td>
                      <td data-label="Unit" className="px-3 py-2 text-sm text-slate-900">
                        {editable ? (
                          <input
                            list="quotation-uoms"
                            maxLength={20}
                            aria-label={`Unit for line ${index + 1}`}
                            className={`${fieldClass} min-w-0 md:w-24 md:min-w-[5rem]`}
                            value={edit ? edit.uom : (original.uom ?? "")}
                            onChange={(e) => setLineEdit(original, { uom: e.target.value })}
                            placeholder="e.g. Hari"
                          />
                        ) : (
                          (original.uom ?? "")
                        )}
                      </td>
                      <td data-label="Price per unit (Rp)" className="px-3 py-2 max-md:col-span-2">
                        {editable ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              inputMode="decimal"
                              min={0}
                              step="any"
                              aria-label={`Price per unit for line ${index + 1}`}
                              className={`${fieldClass} min-w-0 flex-1 text-right tabular-nums md:w-40 md:min-w-[9rem] md:flex-none`}
                              value={edit ? edit.unit_price : priceText(original.unit_price)}
                              onChange={(e) => setLineEdit(original, { unit_price: e.target.value })}
                            />
                            <button
                              type="button"
                              onClick={() => setHelperLineId(original.id)}
                              aria-label={`Open the price calculator for line ${index + 1}`}
                              title="Price calculator (reference only)"
                              className={`${iconButton} shrink-0 cursor-pointer border border-slate-300 bg-white`}
                            >
                              <Calculator className="h-5 w-5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-sm tabular-nums text-slate-900">
                            {original.unit_price === null ? "TBI" : formatRupiah(original.unit_price)}
                          </span>
                        )}
                      </td>
                      <td
                        data-label="Total (Rp)"
                        className="whitespace-nowrap px-3 py-2 text-right text-sm tabular-nums text-slate-900"
                      >
                        {line.unit_price === null ? "-" : formatRupiah(lineTotal(line.quantity, line.unit_price))}
                      </td>
                      <td data-label="Remark" className="px-3 py-2">
                        {editable ? (
                          <input
                            aria-label={`Remark for line ${index + 1}`}
                            className={`${fieldClass} min-w-0 md:w-48 md:min-w-[10rem]`}
                            value={edit ? edit.remarks : (original.remarks ?? "")}
                            onChange={(e) => setLineEdit(original, { remarks: e.target.value })}
                            placeholder="e.g. include blast & paint"
                          />
                        ) : (
                          <span className="text-sm text-slate-700">{original.remarks ?? ""}</span>
                        )}
                      </td>
                      {editable && (
                        <td data-label="Actions" className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => removeLine(original)}
                            className={dangerButton}
                            aria-label={`Remove line ${index + 1} from the quotation`}
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-50">
                <tr>
                  <th scope="row" colSpan={5} className="px-3 py-3 text-right text-sm font-semibold text-slate-800">
                    {opts.totalLabel}
                  </th>
                  <td className="whitespace-nowrap px-3 py-3 text-right text-sm font-semibold tabular-nums text-slate-900">
                    {formatRupiah(indices.reduce((sum, idx) => sum + lineTotal(lineValues[idx].quantity, lineValues[idx].unit_price), 0))}
                  </td>
                  <td colSpan={editable ? 2 : 1} />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
  );

  return (
    <div className={`${PAGE_SHELL} space-y-6`}>
      <Link
        to="/quotations"
        className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-blue-800 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Quotations
      </Link>

      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900 sm:text-3xl">
              Quotation {quotation.quotation_number ? quotation.quotation_number : "(no number yet)"}
            </h1>
            {rev && (
              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-800">
                {rev}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium ${status.className}`}
            >
              <status.Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {status.label}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600 sm:text-base">
            {workOrder?.vessel?.name ?? "No vessel"} · WO {workOrder?.shipyard_wo_number ?? "-"} ·{" "}
            {workOrder?.work_type ?? ""}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Prepared by {quotation.author?.name ?? "-"}
            {quotation.editor?.name ? `, last edited by ${quotation.editor.name}` : ""}
            {quotation.updated_at ? ` on ${formatQuotationDate(quotation.updated_at)}` : ""}
            {quotation.issued_at ? ` · Issued ${formatQuotationDate(quotation.issued_at)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setShowPrint(true)} className={secondaryButton}>
            <Printer className="h-4 w-4" aria-hidden="true" /> Preview and print
          </button>
          {editable && (
            <>
              <button
                type="button"
                onClick={saveAll}
                disabled={!dirty || busy !== null}
                className={secondaryButton}
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                {busy === "save" ? "Saving..." : "Save"}
              </button>
              <button
                type="button"
                onClick={issue}
                disabled={busy !== null}
                className={primaryButton}
              >
                <Lock className="h-4 w-4" aria-hidden="true" />
                {busy === "issue" ? "Issuing..." : "Issue quotation"}
              </button>
              <button
                type="button"
                onClick={() => setShowDelete(true)}
                disabled={busy !== null}
                className={dangerButton}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete draft
              </button>
            </>
          )}
          {isEditor && quotation.status === "ISSUED" && (
            <button type="button" onClick={revise} disabled={busy !== null} className={primaryButton}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {busy === "revise" ? "Creating..." : "New revision"}
            </button>
          )}
        </div>
      </header>

      {message && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-4"
        >
          <p className="flex items-center gap-2 text-sm font-medium text-emerald-900">
            <CheckCircle2 className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
            {message}
          </p>
          <button
            type="button"
            onClick={() => setMessage(null)}
            aria-label="Dismiss message"
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-md text-emerald-900 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          <span className="font-semibold">Something went wrong.</span> {error}
        </div>
      )}

      {deadline && (
        <div
          role={deadline.overdue ? "alert" : "status"}
          className={`rounded-lg border p-4 text-sm font-medium ${
            deadline.overdue
              ? "border-red-300 bg-red-50 text-red-900"
              : "border-amber-300 bg-amber-50 text-amber-950"
          }`}
        >
          Docking quotation due {formatQuotationDate(deadline.dueDate)}: {describeDeadline(deadline)}.
          It stops counting when the quotation is issued.
        </div>
      )}

      {quotation.status === "SUPERSEDED" && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-950">
          A newer revision replaced this one. It is kept as history and cannot be edited.
        </div>
      )}

      {editable && cancelledLines.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-800" aria-hidden="true" />
          <p className="text-sm text-amber-950">
            {cancelledLines.length} work detail{cancelledLines.length === 1 ? " was" : "s were"}{" "}
            cancelled or removed after this was written. Remove the marked line
            {cancelledLines.length === 1 ? "" : "s"}, or issue and then revise: a new revision leaves
            cancelled work details out.
          </p>
        </div>
      )}

      <section aria-label="Work details and prices" className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Prices per work detail</h2>
            <p className="text-sm text-slate-600">
              {pricedCount} of {lines.length} priced. A line left empty prints as TBI (to be
              informed) and counts as zero.
              {editable &&
                " Volume and unit can be changed here too. The calculator button beside a price shows a reference price from cost; type the price you quote yourself."}
            </p>
            {unsizedCount > 0 && (
              <p className="mt-1 flex items-center gap-1 text-sm font-medium text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {unsizedCount} priced line{unsizedCount === 1 ? " has" : "s have"} no volume, so{" "}
                {unsizedCount === 1 ? "it adds" : "they add"} nothing to the total.
              </p>
            )}
          </div>
          {editable && (
            <button
              type="button"
              onClick={syncWorkDetails}
              disabled={busy !== null}
              className={secondaryButton}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {busy === "sync" ? "Checking..." : "Add new work details"}
            </button>
          )}
        </div>

        <fieldset
          disabled={!editable}
          className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 disabled:opacity-90 sm:p-6"
        >
          <legend className="sr-only">Quotation number and date</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Quotation number (required to issue)" htmlFor="q-number">
              <input
                id="q-number"
                className={fieldClass}
                value={header.quotation_number}
                onChange={(e) => setField("quotation_number", e.target.value)}
                placeholder="e.g. 038/B.B.2/SPN/VII/2026"
              />
            </Field>
            <Field label="Quotation date (required to issue)" htmlFor="q-date">
              <input
                id="q-date"
                type="date"
                className={fieldClass}
                value={header.quotation_date}
                onChange={(e) => setField("quotation_date", e.target.value)}
              />
            </Field>
          </div>
        </fieldset>

        <datalist id="quotation-uoms">
          {QUOTATION_UOM_SUGGESTIONS.map((unit) => (
            <option key={unit} value={unit} />
          ))}
        </datalist>
        {renderTable(workIndices, {
          caption: "Estimated price of each work detail",
          firstHeading: "Work detail",
          emptyText:
            "This quotation has no work detail lines. Use “Add new work details” to bring in the work order's work details.",
          totalLabel: generalIndices.length > 0 ? "Subtotal, work details" : "Total (excluding tax)",
        })}
      </section>

      {(generalIndices.length > 0 || editable) && (
        <section aria-label="General services and prices" className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">General services</h2>
              <p className="text-sm text-slate-600">
                Docking and undocking, assistance, shore power, security and the like. They are priced
                like the work above and add to the same total.
              </p>
            </div>
            {editable && (
              <button
                type="button"
                onClick={() => setShowAddService(true)}
                disabled={busy !== null}
                className={secondaryButton}
              >
                <Plus className="h-4 w-4" aria-hidden="true" /> Add general service
              </button>
            )}
          </div>
          {renderTable(generalIndices, {
            caption: "Estimated price of each general service",
            firstHeading: "General service",
            emptyText: "No general services yet. Use “Add general service” to quote one.",
            totalLabel: "Subtotal, general services",
          })}
          {generalIndices.length > 0 && (
            <p className="flex items-center justify-between gap-4 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900">
              <span>Total (excluding tax)</span>
              <span className="tabular-nums">{formatRupiah(total)}</span>
            </p>
          )}
        </section>
      )}

      {showAddService && (
        <QuotationAddServiceDialog
          types={serviceTypes}
          busy={addingService || busy !== null}
          onAdd={addService}
          onClose={() => setShowAddService(false)}
        />
      )}

      {helperIndex >= 0 && (
        <QuotationPriceHelper
          key={helperLineId}
          lineNumber={helperIndex + 1}
          description={lines[helperIndex].description}
          quantity={lineValues[helperIndex].quantity}
          uom={lineValues[helperIndex].uom}
          initial={helperMemory.current[lines[helperIndex].id] ?? EMPTY_PRICE_HELPER}
          onClose={() => setHelperLineId(null)}
          onChange={(state) => {
            helperMemory.current[lines[helperIndex].id] = state;
          }}
        />
      )}

      <section aria-label="Quotation details" className="space-y-5 rounded-lg border border-slate-200 bg-white p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Document details</h2>
          <p className="text-sm text-slate-600">
            Optional. These are printed at the top of the document and can be filled in later.
          </p>
        </div>
        <fieldset disabled={!editable} className="space-y-6 disabled:opacity-90">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Place" htmlFor="q-place">
              <input
                id="q-place"
                className={fieldClass}
                value={header.place}
                onChange={(e) => setField("place", e.target.value)}
              />
            </Field>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">Vessel</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Ship name" htmlFor="q-ship">
                <input
                  id="q-ship"
                  className={`${fieldClass} bg-slate-50`}
                  value={workOrder?.vessel?.name ?? ""}
                  readOnly
                />
              </Field>
              <Field label="Type of work" htmlFor="q-type">
                <input
                  id="q-type"
                  className={fieldClass}
                  value={header.type_of_work}
                  onChange={(e) => setField("type_of_work", e.target.value)}
                />
              </Field>
              <Field label="Dock time" htmlFor="q-dock">
                <input
                  id="q-dock"
                  className={fieldClass}
                  value={header.dock_time}
                  onChange={(e) => setField("dock_time", e.target.value)}
                  placeholder="e.g. Oktober 2026"
                />
              </Field>
              <Field label="Class" htmlFor="q-class">
                <input
                  id="q-class"
                  className={fieldClass}
                  value={header.vessel_class}
                  onChange={(e) => setField("vessel_class", e.target.value)}
                  placeholder="e.g. BKI"
                />
              </Field>
              <Field label="Year built" htmlFor="q-year">
                <input
                  id="q-year"
                  className={fieldClass}
                  value={header.year_built}
                  onChange={(e) => setField("year_built", e.target.value)}
                />
              </Field>
              <Field label="Length overall" htmlFor="q-loa">
                <input
                  id="q-loa"
                  className={fieldClass}
                  value={header.length_overall}
                  onChange={(e) => setField("length_overall", e.target.value)}
                  placeholder="e.g. 28,78 Mtr"
                />
              </Field>
              <Field label="Breadth moulded" htmlFor="q-breadth">
                <input
                  id="q-breadth"
                  className={fieldClass}
                  value={header.breadth_moulded}
                  onChange={(e) => setField("breadth_moulded", e.target.value)}
                />
              </Field>
              <Field label="Depth moulded" htmlFor="q-depth">
                <input
                  id="q-depth"
                  className={fieldClass}
                  value={header.depth_moulded}
                  onChange={(e) => setField("depth_moulded", e.target.value)}
                />
              </Field>
            </div>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">Owner</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Owner" htmlFor="q-owner">
                <input
                  id="q-owner"
                  className={fieldClass}
                  value={header.owner_name}
                  onChange={(e) => setField("owner_name", e.target.value)}
                />
              </Field>
              <Field label="Address" htmlFor="q-address" wide>
                <textarea
                  id="q-address"
                  rows={2}
                  className={fieldClass}
                  value={header.owner_address}
                  onChange={(e) => setField("owner_address", e.target.value)}
                />
              </Field>
              <Field label="Attn." htmlFor="q-attn">
                <input
                  id="q-attn"
                  className={fieldClass}
                  value={header.attn}
                  onChange={(e) => setField("attn", e.target.value)}
                />
              </Field>
              <Field label="Mobile" htmlFor="q-mobile">
                <input
                  id="q-mobile"
                  className={fieldClass}
                  value={header.mobile}
                  onChange={(e) => setField("mobile", e.target.value)}
                />
              </Field>
              <Field label="Telp" htmlFor="q-phone">
                <input
                  id="q-phone"
                  className={fieldClass}
                  value={header.phone}
                  onChange={(e) => setField("phone", e.target.value)}
                />
              </Field>
              <Field label="E-mail" htmlFor="q-email">
                <input
                  id="q-email"
                  className={fieldClass}
                  value={header.email}
                  onChange={(e) => setField("email", e.target.value)}
                />
              </Field>
              <Field label="Cc" htmlFor="q-cc">
                <input
                  id="q-cc"
                  className={fieldClass}
                  value={header.cc}
                  onChange={(e) => setField("cc", e.target.value)}
                />
              </Field>
            </div>
          </div>

          <Field label="Notes and terms (printed under the prices)" htmlFor="q-terms" wide>
            <textarea
              id="q-terms"
              rows={14}
              className={fieldClass}
              value={header.terms}
              onChange={(e) => setField("terms", e.target.value)}
              placeholder="The standard notes. Edit them for this quotation if needed."
            />
          </Field>
        </fieldset>
      </section>

      {showPrint && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quotation preview"
          className="fixed inset-0 z-50 flex flex-col bg-slate-900/70 p-3 sm:p-6"
        >
          <div className="mx-auto flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
              <h2 className="text-base font-semibold text-slate-900">Preview</h2>
              <div className="flex gap-2">
                <button type="button" onClick={() => handlePrint()} className={primaryButton}>
                  <Printer className="h-4 w-4" aria-hidden="true" /> Print
                </button>
                <button type="button" onClick={() => setShowPrint(false)} className={secondaryButton}>
                  Close
                </button>
              </div>
            </div>
            {dirty && (
              <p className="no-print border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                This preview shows your unsaved changes.
              </p>
            )}
            <div className="overflow-y-auto">
              <QuotationPrint
                ref={printRef}
                quotation={{ ...quotation, ...header }}
                lines={lineValues}
              />
            </div>
          </div>
        </div>
      )}

      {showDelete && (
        <DeleteQuotationDialog
          quotation={{
            id: quotation.id,
            revision_no: quotation.revision_no,
            quotation_number: quotation.quotation_number ?? null,
            workOrderNumber: workOrder?.shipyard_wo_number ?? null,
            vesselName: workOrder?.vessel?.name ?? null,
          }}
          onClose={() => setShowDelete(false)}
          onDeleted={(restoredId) => {
            setShowDelete(false);
            if (restoredId) {
              navigate(`/quotations/${restoredId}`, {
                state: {
                  message: `Revision ${quotation.revision_no} draft deleted. The issued quotation is current again.`,
                },
              });
            } else {
              navigate("/quotations", {
                state: {
                  message: "Draft deleted. The work order is back in Waiting for a quotation.",
                },
              });
            }
          }}
        />
      )}
    </div>
  );
}
