import { useId, useState } from "react";
import { Calculator } from "lucide-react";
import { Dialog, labelClass } from "../common/ledgerUi";
import { fieldClass, primaryButton } from "./quotationStatus";
import type { PriceHelperState } from "../../types/quotation.types";
import {
  PRICE_MARKUP_PRESETS,
  PRICE_ROUNDING_STEPS,
  calculateUnitPrice,
  formatQuantity,
  formatRupiah,
} from "../../utils/quotations";

// Blank counts as zero; anything that is not a number of 0 or more is invalid.
const parseAmount = (text: string): number => {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
};

const ROUNDING_LABEL: Record<number, string> = {
  1: "Exact (whole rupiah)",
  1000: "Nearest Rp 1,000",
  10000: "Nearest Rp 10,000",
  100000: "Nearest Rp 100,000",
  500000: "Nearest Rp 500,000",
};

// One cost block (material or labour): the cost per unit, and how much of it
// the work needs, which is either the line's volume or an amount typed here.
function CostBlock({
  title,
  perUnitLabel,
  perUnit,
  onPerUnit,
  same,
  onSame,
  qty,
  onQty,
  volumeText,
  total,
}: {
  title: string;
  perUnitLabel: string;
  perUnit: string;
  onPerUnit: (value: string) => void;
  same: boolean;
  onSame: (value: boolean) => void;
  qty: string;
  onQty: (value: string) => void;
  volumeText: string;
  total: number | null;
}) {
  const perUnitId = useId();
  const sameId = useId();
  const qtyId = useId();
  return (
    <fieldset className="space-y-3 rounded-md border border-slate-200 p-3">
      <legend className="px-1 text-sm font-semibold text-slate-800">{title}</legend>
      <div>
        <label htmlFor={perUnitId} className={labelClass}>
          {perUnitLabel}
        </label>
        <input
          id={perUnitId}
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={perUnit}
          onChange={(e) => onPerUnit(e.target.value)}
          className={`${fieldClass} text-right tabular-nums`}
          placeholder="0"
        />
      </div>
      <div className="space-y-2">
        <label
          htmlFor={sameId}
          className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-800"
        >
          <input
            id={sameId}
            type="checkbox"
            checked={same}
            onChange={(e) => onSame(e.target.checked)}
            className="h-4 w-4 shrink-0 cursor-pointer accent-blue-700"
          />
          Same as the volume on the line ({volumeText})
        </label>
        {!same && (
          <div>
            <label htmlFor={qtyId} className={labelClass}>
              Quantity needed
            </label>
            <input
              id={qtyId}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={qty}
              onChange={(e) => onQty(e.target.value)}
              className={`${fieldClass} text-right tabular-nums`}
              placeholder="0"
            />
          </div>
        )}
      </div>
      <p className="text-sm text-slate-700">
        {title} total:{" "}
        <span className="font-semibold tabular-nums">
          {total === null ? "-" : `Rp ${formatRupiah(total)}`}
        </span>
      </p>
    </fieldset>
  );
}

export default function QuotationPriceHelper({
  lineNumber,
  description,
  quantity,
  uom,
  initial,
  onChange,
  onClose,
}: {
  lineNumber: number;
  description: string;
  quantity: number | null;
  uom: string | null;
  initial: PriceHelperState;
  // Called on every change so the page can bring the figures back if the line
  // is reopened. The calculator never writes a price into the quotation.
  onChange: (state: PriceHelperState) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<PriceHelperState>(initial);
  const ids = {
    custom: useId(),
    round: useId(),
    markup: useId(),
  };

  const volume = quantity !== null && quantity > 0 ? quantity : null;
  const volumeText =
    quantity === null ? "not set" : `${formatQuantity(quantity)} ${uom ?? ""}`.trim();

  const material = parseAmount(state.material);
  const labour = parseAmount(state.labour);
  const materialQty = state.materialSame ? (volume ?? 0) : parseAmount(state.materialQty);
  const labourQty = state.labourSame ? (volume ?? 0) : parseAmount(state.labourQty);
  const customMarkup = parseAmount(state.custom);
  const markupPercent = state.markup === "custom" ? customMarkup : Number(state.markup);
  const invalid = [material, labour, materialQty, labourQty, markupPercent].some(Number.isNaN);

  const priceAt = (percent: number) =>
    calculateUnitPrice({
      materialPerUnit: material,
      labourPerUnit: labour,
      materialQty,
      labourQty,
      volume: volume ?? 0,
      markupPercent: percent,
      roundTo: state.roundTo,
    });

  const result = invalid ? null : priceAt(markupPercent);
  const ready = !!result && volume !== null && result.cost > 0;
  const total = ready && result && volume !== null ? result.price * volume : null;

  const set = (patch: Partial<PriceHelperState>) => {
    const next = { ...state, ...patch };
    setState(next);
    onChange(next);
  };

  const optionClass = (selected: boolean) =>
    `flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm ${
      selected ? "border-blue-700 bg-blue-50 text-slate-900" : "border-slate-300 bg-white text-slate-800"
    }`;

  return (
    <Dialog
      title={`Price calculator, line ${lineNumber}`}
      icon={Calculator}
      onClose={onClose}
      footer={
        <button type="button" onClick={onClose} className={primaryButton}>
          Close
        </button>
      }
    >
      <div className="space-y-4">
        <p className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          For reference only. Type the price you are quoting in the price box yourself; nothing
          here is copied into the quotation or saved.
        </p>
        <p className="text-sm text-slate-800">
          <span className="font-semibold">{description}</span>
          <span className="block text-slate-600">Volume on the line: {volumeText}</span>
        </p>

        <CostBlock
          title="Material"
          perUnitLabel="Material cost per unit (Rp)"
          perUnit={state.material}
          onPerUnit={(value) => set({ material: value })}
          same={state.materialSame}
          onSame={(value) => set({ materialSame: value })}
          qty={state.materialQty}
          onQty={(value) => set({ materialQty: value })}
          volumeText={volumeText}
          total={invalid ? null : (result?.materialTotal ?? null)}
        />
        <CostBlock
          title="Labour"
          perUnitLabel="Labour / service cost per unit (Rp)"
          perUnit={state.labour}
          onPerUnit={(value) => set({ labour: value })}
          same={state.labourSame}
          onSame={(value) => set({ labourSame: value })}
          qty={state.labourQty}
          onQty={(value) => set({ labourQty: value })}
          volumeText={volumeText}
          total={invalid ? null : (result?.labourTotal ?? null)}
        />

        {volume === null ? (
          <p
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900"
          >
            This line has no volume yet. Enter it on the line first: the price per unit is the
            total cost divided by that volume.
          </p>
        ) : (
          <p className="text-sm text-slate-800">
            Total cost: Rp {invalid || !result ? "-" : formatRupiah(result.cost)}. Cost per unit
            (total ÷ {volumeText}):{" "}
            <span className="font-semibold tabular-nums">
              Rp {invalid || !result ? "-" : formatRupiah(result.costPerUnit)}
            </span>
          </p>
        )}

        <fieldset className="space-y-2">
          <legend className={labelClass}>Markup on cost</legend>
          {PRICE_MARKUP_PRESETS.map((percent) => {
            const selected = state.markup === String(percent);
            return (
              <label key={percent} className={optionClass(selected)}>
                <input
                  type="radio"
                  name={ids.markup}
                  checked={selected}
                  onChange={() => set({ markup: String(percent) })}
                  className="h-4 w-4 cursor-pointer accent-blue-700"
                />
                <span className="font-medium">+{percent}%</span>
                <span className="ml-auto tabular-nums text-slate-800">
                  {invalid || !ready ? "-" : `Rp ${formatRupiah(priceAt(percent).price)}`}
                </span>
              </label>
            );
          })}
          <div className={optionClass(state.markup === "custom")}>
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="radio"
                name={ids.markup}
                checked={state.markup === "custom"}
                onChange={() => set({ markup: "custom" })}
                className="h-4 w-4 cursor-pointer accent-blue-700"
              />
              <span className="font-medium">Other</span>
            </label>
            <div className="ml-auto flex items-center gap-2">
              <label htmlFor={ids.custom} className="sr-only">
                Custom markup percentage
              </label>
              <input
                id={ids.custom}
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={state.custom}
                onFocus={() => set({ markup: "custom" })}
                onChange={(e) => set({ markup: "custom", custom: e.target.value })}
                className={`${fieldClass} w-24 text-right tabular-nums`}
                placeholder="0"
              />
              <span aria-hidden="true">%</span>
            </div>
          </div>
        </fieldset>

        <div>
          <label htmlFor={ids.round} className={labelClass}>
            Round the price to
          </label>
          <select
            id={ids.round}
            value={state.roundTo}
            onChange={(e) => set({ roundTo: Number(e.target.value) })}
            className={fieldClass}
          >
            {PRICE_ROUNDING_STEPS.map((step) => (
              <option key={step} value={step}>
                {ROUNDING_LABEL[step]}
              </option>
            ))}
          </select>
        </div>

        {invalid && (
          <p
            role="alert"
            className="rounded-md border border-red-300 bg-red-50 p-3 text-sm font-medium text-red-900"
          >
            Enter each figure as a number of 0 or more.
          </p>
        )}

        <div aria-live="polite" className="rounded-md border border-slate-200 bg-slate-50 p-3">
          <p className="text-sm text-slate-700">Calculated price per unit (reference)</p>
          <p className="text-xl font-semibold tabular-nums text-slate-900">
            {ready && result ? `Rp ${formatRupiah(result.price)}` : "Enter a cost to see the price"}
          </p>
          {total !== null && (
            <p className="mt-1 text-sm tabular-nums text-slate-700">
              Total for the volume: Rp {formatRupiah(total)}
            </p>
          )}
        </div>

        <p className="text-sm text-slate-600">
          The figures above stay on this page while you work, so reopening the line shows them
          again. They are cleared when you leave the page.
        </p>
      </div>
    </Dialog>
  );
}
