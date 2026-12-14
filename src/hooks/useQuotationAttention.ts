import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import {
  QUOTATION_GO_LIVE_DATE,
  isDockingWorkType,
  quotationDeadline,
} from "../utils/quotations";

export interface QuotationAttention {
  // Work orders created since go-live that have no quotation yet.
  waiting: number;
  // Of those, the docking ones (they carry the 7-working-day deadline).
  docking: number;
  overdue: number;
  // Earliest due date among docking quotations that are not overdue yet.
  nextDue: string | null;
}

const EMPTY: QuotationAttention = { waiting: 0, docking: 0, overdue: 0, nextDue: null };

// What the Dashboard's "Quotations waiting" card shows. It counts the same
// thing as the "Waiting for a quotation" panel on the Quotations page, so the
// two always agree. Only loaded when `enabled` (the roles that see the card).
export function useQuotationAttention(enabled: boolean) {
  const [data, setData] = useState<QuotationAttention>(EMPTY);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const { data: wos, error: woError } = await supabase
        .from("work_order")
        .select("id, work_type, created_at")
        .is("deleted_at", null)
        .gte("created_at", QUOTATION_GO_LIVE_DATE);
      if (woError) throw woError;

      const { data: active, error: activeError } = await supabase
        .from("quotations")
        .select("work_order_id")
        .is("deleted_at", null)
        .neq("status", "SUPERSEDED");
      if (activeError) throw activeError;
      const hasQuotation = new Set((active ?? []).map((q) => q.work_order_id as number));

      let docking = 0;
      let overdue = 0;
      let nextDue: string | null = null;
      const pending = (wos ?? []).filter((wo) => !hasQuotation.has(wo.id as number));
      pending.forEach((wo) => {
        if (!isDockingWorkType(wo.work_type as string | null)) return;
        docking += 1;
        const deadline = quotationDeadline(wo.created_at as string);
        if (deadline.overdue) {
          overdue += 1;
        } else if (!nextDue || deadline.dueDate < nextDue) {
          nextDue = deadline.dueDate;
        }
      });

      setData({ waiting: pending.length, docking, overdue, nextDue });
    } catch (err) {
      console.error("Error loading quotation attention:", err);
      setError(err instanceof Error ? err.message : "Failed to load quotations");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) load();
  }, [enabled, load]);

  return { ...data, loading: enabled && loading, error, refetch: load };
}
