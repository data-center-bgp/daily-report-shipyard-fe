import {
  INDONESIAN_NATIONAL_HOLIDAYS,
  calcWorkingDays,
  parseISODateUTC,
} from "./indonesianHolidays";
import { workTypeGroup } from "../constants/workTypes";
import type { PriceHelperState } from "../types/quotation.types";

// Docking work orders get a deadline for their quotation. Every other kind of
// work is still tracked, but never flagged.
export const DOCKING_QUOTATION_WORKING_DAYS = 7;

// Only work orders created on or after this date are expected to have a
// quotation. Older ones predate the module and would all show as overdue.
export const QUOTATION_GO_LIVE_DATE = "2026-12-15";

export const isDockingWorkType = (workType: string | null | undefined) =>
  workTypeGroup(workType ?? "") === "Docking";

const pad = (n: number) => String(n).padStart(2, "0");

// The calendar day, in the viewer's own time zone, as yyyy-mm-dd.
export function localIsoDate(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nextIsoDay(iso: string): string {
  const d = parseISODateUTC(iso);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// The date a quotation is due: the Nth working day after the work order was
// created. Same working-day rule as the rest of the app (Saturday counts;
// Sundays and national holidays do not).
export function quotationDueDate(
  workOrderCreatedAt: string,
  workingDays = DOCKING_QUOTATION_WORKING_DAYS,
): string {
  let cursor = localIsoDate(workOrderCreatedAt);
  let counted = 0;
  while (counted < workingDays) {
    cursor = nextIsoDay(cursor);
    const isSunday = parseISODateUTC(cursor).getUTCDay() === 0;
    if (!isSunday && !INDONESIAN_NATIONAL_HOLIDAYS.has(cursor)) counted++;
  }
  return cursor;
}

export interface DeadlineInfo {
  dueDate: string;
  // Working days left (0 on the due date itself). Negative once overdue.
  workingDaysLeft: number;
  overdue: boolean;
}

export function quotationDeadline(
  workOrderCreatedAt: string,
  today: Date = new Date(),
): DeadlineInfo {
  const dueDate = quotationDueDate(workOrderCreatedAt);
  const todayIso = localIsoDate(today);
  if (todayIso > dueDate) {
    return {
      dueDate,
      workingDaysLeft: -calcWorkingDays(nextIsoDay(dueDate), todayIso),
      overdue: true,
    };
  }
  return {
    dueDate,
    workingDaysLeft:
      todayIso === dueDate ? 0 : calcWorkingDays(nextIsoDay(todayIso), dueDate),
    overdue: false,
  };
}

export function describeDeadline(info: DeadlineInfo): string {
  if (info.overdue) {
    const n = -info.workingDaysLeft;
    return `${n} working day${n === 1 ? "" : "s"} overdue`;
  }
  if (info.workingDaysLeft === 0) return "Due today";
  const n = info.workingDaysLeft;
  return `${n} working day${n === 1 ? "" : "s"} left`;
}

// The holiday list is kept by hand, one year at a time. Past its last year a
// deadline would count public holidays as working days.
export function holidayDataCovers(isoDate: string): boolean {
  const year = isoDate.slice(0, 4);
  for (const day of INDONESIAN_NATIONAL_HOLIDAYS) {
    if (day.startsWith(year)) return true;
  }
  return false;
}

export function formatQuotationDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = parseISODateUTC(iso.slice(0, 10));
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const rupiah = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
export const formatRupiah = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : rupiah.format(Math.round(n));

const quantityFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
export const formatQuantity = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : quantityFormat.format(n);

export const lineTotal = (
  quantity: number | null | undefined,
  unitPrice: number | null | undefined,
) => (unitPrice === null || unitPrice === undefined ? 0 : (quantity ?? 0) * unitPrice);

// Units PPIC reaches for when pricing. A quotation line takes any text, so
// these are only suggestions; the first block matches what work details use.
// The unit a general service type is counted in, written the way a quotation
// prints it.
export const serviceUomText = (uom: string | null | undefined): string => {
  switch ((uom ?? "").toLowerCase()) {
    case "day":
      return "Hari";
    case "ton":
      return "Ton";
    case "kali":
      return "Kali";
    case "ls":
      return "Ls";
    case "bulan":
      return "Bulan";
    default:
      return "";
  }
};

export const QUOTATION_UOM_SUGGESTIONS = [
  "Ls",
  "Unit",
  "Pcs",
  "Lbr",
  "Set",
  "Kali",
  "Hari",
  "Bulan",
  "Kg",
  "Ton",
  "m\u00b2",
  "m",
  "Layer",
];

// How a unit price is worked out from cost, as PPIC's estimate sheet does it:
// (material + labour per unit) plus a markup. The three markups are the ones
// the sheet carries as columns; a custom percentage is allowed too.
export const PRICE_MARKUP_PRESETS = [30, 40, 60] as const;

export const PRICE_ROUNDING_STEPS = [1, 1000, 10000, 100000, 500000] as const;

export const EMPTY_PRICE_HELPER: PriceHelperState = {
  material: "",
  labour: "",
  materialSame: true,
  materialQty: "",
  labourSame: true,
  labourQty: "",
  markup: "60",
  custom: "",
  roundTo: 1,
};

export interface PriceCalculationInput {
  materialPerUnit: number;
  labourPerUnit: number;
  // How much material and labour the work needs; not always the line volume.
  materialQty: number;
  labourQty: number;
  // The line's volume: the price is quoted per one of these.
  volume: number;
  markupPercent: number;
  roundTo: number;
}

export interface PriceCalculation {
  materialTotal: number;
  labourTotal: number;
  cost: number;
  costPerUnit: number;
  price: number;
}

// Total cost of the line, its cost per unit of the line volume, and the price
// that follows from it, rounded to a whole rupiah at least (the sheet's
// decimals are just floating-point noise). Without a volume there is no
// "per unit", so the per-unit figures stay zero.
export function calculateUnitPrice({
  materialPerUnit,
  labourPerUnit,
  materialQty,
  labourQty,
  volume,
  markupPercent,
  roundTo,
}: PriceCalculationInput): PriceCalculation {
  const materialTotal = materialPerUnit * materialQty;
  const labourTotal = labourPerUnit * labourQty;
  const cost = materialTotal + labourTotal;
  const costPerUnit = volume > 0 ? cost / volume : 0;
  const step = roundTo >= 1 ? roundTo : 1;
  const raw = costPerUnit * (1 + markupPercent / 100);
  return { materialTotal, labourTotal, cost, costPerUnit, price: Math.round(raw / step) * step };
}

// "1 - 2" style label: the revision shown next to a number, if any.
export const revisionLabel = (revisionNo: number) =>
  revisionNo > 0 ? `Rev ${revisionNo}` : "";

/**
 * The standard notes printed under the prices, taken from PPIC's sample
 * quotation (Indonesian line, then its English line) with its spelling
 * mistakes corrected. A new quotation starts with these and PPIC can edit
 * them for that quotation.
 */
const STANDARD_NOTES: [string, string][] = [
  ["Apabila pekerjaan di cancel maka akan dikenakan biaya jasa bongkar sebesar 50 %.", "If the work is canceled, a loading fee of 50% will be charged."],
  ["Harga tidak termasuk pajak (PPN & PPH).", "Price do not include tax (VAT & PPH)"],
  ["Harga tidak termasuk biaya akomodasi apabila di luar Galangan Pulau Atas.", "Price do not include accommodation costs if outside Galangan Pulau Atas."],
  ["Jumlah pekerjaan akan menyesuaikan dengan actual pekerjaan lapangan", "The amount of work will adjust to the actual field work."],
  ["Harga bisa saja berubah (Estimasi Harga), sesuai dengan pekerjaan perbaikan diatas kapal", "Price may change (Estimated Price), according to the repair work on the ship."],
  ["Penawaran ini hanya estimasi biaya yang dikerjakan,harga material dan jasa akan menyesuaikan kembali dengan pekerjaan dilapangan", "The offer is only an estimate of the costs worked, the prices of materials and services will adjust to work in the field."],
  ["Kapal yang akan docking wajib mengosongkan muatan.", "The vessel will dock must be required clear the cargo"],
  ["Setiap pekerjaan yang dilakukan oleh vendor luar selain Galangan akan di charge sebesar 15 % biaya", "Every work done by outside vendor others shipyard will be charge 15%"],
  ["Seluruh kapal yang berada di wilayah galangan akan dikenakan charge tambat dan wajib menggunakan power supply dari Barokah Galangan Perkasa", "All ships in the shipyard area will be charged a mooring charge and must use power supply from Barokah Galangan Perkasa"],
  ["Melakukan pembayaran 30% sebelum kapal naik dock", "30% payment before docking"],
  ["Melakukan pembayaran sebesar 50% setelah pekerjaan mencapai 70%", "50% payment after docking progress reach 70% of work"],
  ["Melakukan pelunasan pembayaran sebesar 20% setelah kapal selesai dock", "20% repayment when docking finish"],
  ["Pekerjaan tambahan diluar dari list docking awal akan dikenakan biaya dua kali lipat.", "Additional work outside of the initial docking list will be cost twice."],
];

export const DEFAULT_QUOTATION_TERMS = STANDARD_NOTES.map(
  ([indonesian, english], index) => `${index + 1}. ${indonesian}\n    ${english}`,
).join("\n");
