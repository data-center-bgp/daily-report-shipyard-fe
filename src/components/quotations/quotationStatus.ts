import { CheckCircle2, History, Pencil, type LucideIcon } from "lucide-react";
import type { QuotationStatus } from "../../types/quotation.types";

// A status as a word and an icon as well as a tint, so colour is never the
// only thing telling the states apart (same approach as the docking plans).
export interface QuotationStatusStyle {
  label: string;
  className: string;
  Icon: LucideIcon;
}

export const QUOTATION_STATUS: Record<QuotationStatus, QuotationStatusStyle> = {
  DRAFT: {
    label: "Draft",
    className: "bg-slate-100 text-slate-800",
    Icon: Pencil,
  },
  ISSUED: {
    label: "Issued",
    className: "bg-emerald-50 text-emerald-800",
    Icon: CheckCircle2,
  },
  SUPERSEDED: {
    label: "Replaced by a newer revision",
    className: "bg-amber-50 text-amber-900",
    Icon: History,
  },
};

export const QUOTATION_STATUS_ORDER: QuotationStatus[] = [
  "DRAFT",
  "ISSUED",
  "SUPERSEDED",
];

export {
  primaryButton,
  secondaryButton,
  dangerButton,
  fieldClass,
} from "../plans/planStatus";
