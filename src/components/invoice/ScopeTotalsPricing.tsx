import { Lock, Scale } from "lucide-react";
import {
  formatScopeTotalQuantity,
  scopeTotalPriceChange,
  scopeUnitPriceChange,
  type ScopeTotalPrice,
} from "../../utils/scopeTotals";

interface Props {
  lines: ScopeTotalPrice[];
  locked: boolean;
  formatCurrency: (amount: number) => string;
  onChange: (lineId: number, next: ScopeTotalPrice) => void;
  // Name the BASTP under each scope when the invoice covers several.
  showBastp?: boolean;
}

// Finance prices each work scope that PPIC billed as one total (New Building).
// The work details of that scope carry no price of their own.
export default function ScopeTotalsPricing({
  lines,
  locked,
  formatCurrency,
  onChange,
  showBastp = false,
}: Props) {
  return (
    <div className="bg-white rounded-lg shadow">
      <div className="p-6 border-b border-gray-200">
        <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
          <Scale className="w-5 h-5" aria-hidden="true" /> Scope Totals Pricing
        </h2>
        <p className="text-sm text-gray-600 mt-1">
          These work scopes are billed as one total, so their work details below
          need no price. Enter the price per unit or the whole amount, and the
          other follows.
        </p>
        {locked && (
          <p className="text-sm text-yellow-700 mt-2 flex items-center gap-1">
            <Lock className="w-3.5 h-3.5" /> Pricing is locked because this
            invoice is marked as paid.
          </p>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="table-stack min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                Work Scope
              </th>
              <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase">
                Quantity
              </th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                Unit Price (IDR)
              </th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">
                Payment Price (IDR)
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                Remarks
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {lines.map((line) => (
              <tr key={line.id} className="hover:bg-gray-50">
                <td className="px-4 py-4 text-sm font-medium text-gray-900">
                  {line.name}
                  {showBastp && line.bastp_number && (
                    <div className="text-xs font-normal text-gray-500 mt-1">
                      BASTP {line.bastp_number}
                    </div>
                  )}
                </td>
                <td className="px-4 py-4 text-center" data-label="Quantity">
                  <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-blue-100 text-blue-800">
                    {formatScopeTotalQuantity(line)}
                  </span>
                </td>
                <td className="px-4 py-4" data-label="Unit price (IDR)">
                  <label
                    htmlFor={`scope-unit-${line.id}`}
                    className="sr-only"
                  >
                    Unit price for {line.name}
                  </label>
                  <input
                    id={`scope-unit-${line.id}`}
                    type="text"
                    inputMode="decimal"
                    value={line.unit_text}
                    onChange={(e) =>
                      onChange(
                        line.id,
                        scopeUnitPriceChange(line, e.target.value),
                      )
                    }
                    onFocus={(e) => e.target.select()}
                    disabled={locked}
                    className="min-h-11 w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-right disabled:bg-gray-100 disabled:cursor-not-allowed"
                    placeholder={`per ${line.uom}`}
                  />
                </td>
                <td className="px-4 py-4" data-label="Payment price (IDR)">
                  <label
                    htmlFor={`scope-total-${line.id}`}
                    className="sr-only"
                  >
                    Payment price for {line.name}
                  </label>
                  <input
                    id={`scope-total-${line.id}`}
                    type="text"
                    inputMode="numeric"
                    value={
                      line.payment_price === 0 ? "" : String(line.payment_price)
                    }
                    onChange={(e) =>
                      onChange(
                        line.id,
                        scopeTotalPriceChange(line, e.target.value),
                      )
                    }
                    onFocus={(e) => e.target.select()}
                    disabled={locked}
                    className="min-h-11 w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-right font-bold text-green-900 disabled:bg-gray-100 disabled:cursor-not-allowed"
                    placeholder="0"
                  />
                  {line.payment_price > 0 && (
                    <div className="text-xs text-gray-500 mt-1 text-right">
                      {formatCurrency(line.payment_price)}
                    </div>
                  )}
                </td>
                <td
                  className="px-4 py-4 text-sm text-gray-600"
                  data-label="Remarks"
                >
                  {line.remarks || "-"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
