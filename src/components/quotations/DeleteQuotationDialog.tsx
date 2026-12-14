import { useState } from "react";
import { Trash2 } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { ActivityLogService } from "../../services/activityLogService";
import { Dialog } from "../common/ledgerUi";
import { dangerButton, secondaryButton } from "./quotationStatus";
import { revisionLabel } from "../../utils/quotations";

export interface DeletableQuotation {
  id: number;
  revision_no: number;
  quotation_number: string | null;
  workOrderNumber: string | null;
  vesselName: string | null;
}

// Confirms and deletes a quotation draft. The database function refuses anything
// that is not a draft, so an issued quotation cannot be deleted from here either.
export default function DeleteQuotationDialog({
  quotation,
  onClose,
  onDeleted,
}: {
  quotation: DeletableQuotation;
  onClose: () => void;
  // `restoredId` is the issued quotation that became current again when the
  // draft was a revision; null when the draft was the first version.
  onDeleted: (restoredId: number | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRevision = quotation.revision_no > 0;
  const label = quotation.quotation_number || `draft #${quotation.id}`;
  const rev = revisionLabel(quotation.revision_no);

  const confirmDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc("delete_quotation_draft", {
        p_quotation_id: quotation.id,
      });
      if (rpcError) throw rpcError;
      await ActivityLogService.logActivity({
        action: "delete",
        tableName: "quotations",
        recordId: quotation.id,
        description: `Deleted draft quotation ${label}${rev ? ` (${rev})` : ""}${
          quotation.workOrderNumber ? ` for WO ${quotation.workOrderNumber}` : ""
        }`,
      });
      onDeleted((data as number | null) ?? null);
    } catch (err) {
      console.error("Error deleting quotation draft:", err);
      setError(
        err instanceof Error
          ? err.message
          : String((err as { message?: string })?.message ?? "Failed to delete the draft"),
      );
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Delete this draft?"
      icon={Trash2}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={secondaryButton}>
            Keep the draft
          </button>
          <button type="button" onClick={confirmDelete} disabled={busy} className={dangerButton}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {busy ? "Deleting..." : "Delete draft"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-slate-800">
        <p>
          <span className="font-semibold">{label}</span>
          {rev ? ` (${rev})` : ""} for{" "}
          <span className="font-semibold">{quotation.vesselName ?? "this vessel"}</span>
          {quotation.workOrderNumber ? `, WO ${quotation.workOrderNumber}` : ""}, and every price
          entered on it, will be deleted.
        </p>
        {isRevision ? (
          <p>
            The previous issued quotation becomes the current one again. Nothing else changes.
          </p>
        ) : (
          <p>
            The work order goes back to &quot;Waiting for a quotation&quot;, so a new quotation can
            be started later.
          </p>
        )}
        <p className="text-slate-700">Only drafts can be deleted. An issued quotation stays locked.</p>
        {error && (
          <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 font-medium text-red-900">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
