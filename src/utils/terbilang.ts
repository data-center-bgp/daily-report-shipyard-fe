/**
 * Converts a non-negative integer into Indonesian words ("terbilang"),
 * e.g. 17 -> "Tujuh Belas", 100 -> "Seratus". Used for the Work Order
 * document's "Target Total Hari: 17 ( Tujuh Belas ) Hari" style text.
 *
 * Handles 0 up to the largest safe integer (well into the quadrillions), so it
 * also reads out rupiah amounts on the quotation. Results below 1,000,000 are
 * unchanged from the original day-count version.
 */
const ONES = [
  "",
  "Satu",
  "Dua",
  "Tiga",
  "Empat",
  "Lima",
  "Enam",
  "Tujuh",
  "Delapan",
  "Sembilan",
];

function belowHundred(n: number): string {
  if (n < 10) return ONES[n];
  if (n < 20) return n === 10 ? "Sepuluh" : `${ONES[n - 10]} Belas`;
  const tens = Math.floor(n / 10);
  const rest = n % 10;
  return rest === 0 ? `${ONES[tens]} Puluh` : `${ONES[tens]} Puluh ${ONES[rest]}`;
}

function belowThousand(n: number): string {
  if (n < 100) return belowHundred(n);
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const prefix = hundreds === 1 ? "Seratus" : `${ONES[hundreds]} Ratus`;
  return rest === 0 ? prefix : `${prefix} ${belowHundred(rest)}`;
}

const GROUP_NAMES = ["", "Ribu", "Juta", "Miliar", "Triliun", "Kuadriliun"];

export function terbilang(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n === 0) return "Nol";

  const rounded = Math.round(n);
  if (rounded < 1000) return belowThousand(rounded);

  // Split into groups of three digits, lowest first: 82,621,300 -> [300, 621, 82].
  const groups: number[] = [];
  for (let rest = rounded; rest > 0; rest = Math.floor(rest / 1000)) {
    groups.push(rest % 1000);
  }

  const words: string[] = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const value = groups[index];
    if (value === 0) continue;
    if (index === 1 && value === 1) {
      words.push("Seribu");
    } else {
      const name = GROUP_NAMES[index];
      words.push(name ? `${belowThousand(value)} ${name}` : belowThousand(value));
    }
  }
  return words.join(" ");
}
