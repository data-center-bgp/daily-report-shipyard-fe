import { Scale } from "lucide-react";
import { SCOPE_TOTAL_UOMS } from "../../utils/scopeTotals";

export interface ScopeTotalInput {
  // Kept as typed so a half-written number ("204780.") is not rewritten while
  // the user is still typing; parsed on save.
  quantity: string;
  uom: string;
  remarks: string;
}

export interface ScopeOption {
  id: number;
  name: string;
  itemCount: number;
}

interface Props {
  scopes: ScopeOption[];
  values: Record<number, ScopeTotalInput>;
  disabled?: boolean;
  onToggle: (scopeId: number) => void;
  onChange: (
    scopeId: number,
    field: keyof ScopeTotalInput,
    value: string,
  ) => void;
}

// Lets PPIC bill a whole work scope of a New Building BASTP as one quantity
// (e.g. Steelwork 204.780 Kg). Finance only enters the price on the invoice.
export default function ScopeTotalsPicker({
  scopes,
  values,
  disabled,
  onToggle,
  onChange,
}: Props) {
  return (
    <div className="bg-white rounded-lg shadow p-6">
      <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
        <Scale className="w-5 h-5" aria-hidden="true" /> Scope Totals{" "}
        <span className="text-sm font-normal text-gray-500">(optional)</span>
      </h2>
      <p className="text-sm text-gray-600 mt-1">
        New Building only. Tick a work scope to bill it as one quantity, for
        example Steelwork by weight. Its work details stay listed on the BASTP
        without a price, and Finance enters one price for the whole scope on the
        invoice.
      </p>

      <ul className="mt-4 space-y-3">
        {scopes.map((scope) => {
          const value = values[scope.id];
          const ticked = !!value;
          const idBase = `scope-total-${scope.id}`;
          return (
            <li
              key={scope.id}
              className={`rounded-lg border p-4 ${
                ticked
                  ? "border-blue-300 bg-blue-50"
                  : "border-gray-200 bg-white"
              }`}
            >
              <label
                htmlFor={`${idBase}-tick`}
                className={`flex min-h-11 items-center gap-3 ${
                  disabled ? "cursor-not-allowed" : "cursor-pointer"
                }`}
              >
                <input
                  id={`${idBase}-tick`}
                  type="checkbox"
                  checked={ticked}
                  disabled={disabled}
                  onChange={() => onToggle(scope.id)}
                  className="h-5 w-5 cursor-pointer rounded border-gray-300 text-blue-600 focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed"
                />
                <span className="text-sm font-semibold text-gray-900">
                  {scope.name}
                </span>
                <span className="text-sm text-gray-600">
                  {scope.itemCount} work detail{scope.itemCount === 1 ? "" : "s"}
                </span>
                <span className="ml-auto text-sm text-gray-700">
                  Bill as one total
                </span>
              </label>

              {ticked && (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor={`${idBase}-qty`}
                      className="mb-1 block text-sm font-medium text-gray-700"
                    >
                      Quantity
                    </label>
                    <input
                      id={`${idBase}-qty`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={value.quantity}
                      disabled={disabled}
                      onChange={(e) =>
                        onChange(scope.id, "quantity", e.target.value)
                      }
                      placeholder="e.g. 204780"
                      className="min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2 focus:border-transparent focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${idBase}-uom`}
                      className="mb-1 block text-sm font-medium text-gray-700"
                    >
                      Unit
                    </label>
                    <select
                      id={`${idBase}-uom`}
                      value={value.uom}
                      disabled={disabled}
                      onChange={(e) =>
                        onChange(scope.id, "uom", e.target.value)
                      }
                      className="min-h-11 w-full cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-2 focus:border-transparent focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:bg-gray-100"
                    >
                      {SCOPE_TOTAL_UOMS.map((uom) => (
                        <option key={uom} value={uom}>
                          {uom}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor={`${idBase}-remarks`}
                      className="mb-1 block text-sm font-medium text-gray-700"
                    >
                      Remarks <span className="text-gray-500">(optional)</span>
                    </label>
                    <input
                      id={`${idBase}-remarks`}
                      type="text"
                      value={value.remarks}
                      disabled={disabled}
                      onChange={(e) =>
                        onChange(scope.id, "remarks", e.target.value)
                      }
                      className="min-h-11 w-full rounded-lg border border-gray-300 px-3 py-2 focus:border-transparent focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100"
                    />
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
