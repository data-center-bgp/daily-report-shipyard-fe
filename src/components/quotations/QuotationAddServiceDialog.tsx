import { useId, useState } from "react";
import { Plus } from "lucide-react";
import { Dialog, labelClass } from "../common/ledgerUi";
import { fieldClass, primaryButton, secondaryButton } from "./quotationStatus";
import type { GeneralServiceType } from "../../types/quotation.types";
import { serviceUomText } from "../../utils/quotations";

export interface NewServiceLine {
  service_type_id: number;
  description: string;
  quantity: number | null;
  uom: string | null;
}

// Adds one general service line to a draft quotation: pick the service from
// the app's list, then say what is quoted, how much, and in which unit. The
// price is typed on the line afterwards, like any other line.
export default function QuotationAddServiceDialog({
  types,
  busy,
  onAdd,
  onClose,
}: {
  types: GeneralServiceType[];
  busy: boolean;
  onAdd: (line: NewServiceLine) => void;
  onClose: () => void;
}) {
  const typeId = useId();
  const descId = useId();
  const qtyId = useId();
  const uomId = useId();
  const listId = useId();

  const [serviceId, setServiceId] = useState("");
  const [description, setDescription] = useState("");
  // Until PPIC types their own wording, the description follows the service.
  const [wordingTyped, setWordingTyped] = useState(false);
  const [quantity, setQuantity] = useState("");
  const [uom, setUom] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const pick = (value: string) => {
    setServiceId(value);
    const type = types.find((t) => String(t.id) === value);
    if (!type) return;
    if (!wordingTyped) setDescription(type.service_name ?? "");
    setUom(serviceUomText(type.uom));
  };

  const submit = () => {
    const type = types.find((t) => String(t.id) === serviceId);
    if (!type) {
      setProblem("Choose the general service.");
      return;
    }
    if (description.trim() === "") {
      setProblem("Write what is being quoted.");
      return;
    }
    const qty = quantity.trim() === "" ? null : Number(quantity);
    if (qty !== null && !(Number.isFinite(qty) && qty >= 0)) {
      setProblem("Volume must be a number of 0 or more.");
      return;
    }
    setProblem(null);
    onAdd({
      service_type_id: type.id,
      description: description.trim(),
      quantity: qty,
      uom: uom.trim() === "" ? null : uom.trim(),
    });
  };

  return (
    <Dialog
      title="Add a general service"
      icon={Plus}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={secondaryButton}>
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={busy} className={primaryButton}>
            {busy ? "Adding..." : "Add to quotation"}
          </button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div>
          <label htmlFor={typeId} className={labelClass}>
            General service
          </label>
          <select
            id={typeId}
            className={fieldClass}
            value={serviceId}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">Choose a service</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.service_name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={descId} className={labelClass}>
            Quoted as
          </label>
          <input
            id={descId}
            className={fieldClass}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setWordingTyped(true);
            }}
            placeholder="e.g. Tug boat assistance for docking"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={qtyId} className={labelClass}>
              Volume
            </label>
            <input
              id={qtyId}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              className={`${fieldClass} text-right tabular-nums`}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor={uomId} className={labelClass}>
              Unit
            </label>
            <input
              id={uomId}
              list={listId}
              maxLength={20}
              className={fieldClass}
              value={uom}
              onChange={(e) => setUom(e.target.value)}
              placeholder="e.g. Hari"
            />
            <datalist id={listId}>
              {["Ls", "Kali", "Hari", "Bulan", "Kg", "Ton", "Unit"].map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </div>
        </div>
        {problem && (
          <p role="alert" className="text-sm font-medium text-red-800">
            {problem}
          </p>
        )}
        <p className="text-sm text-slate-600">
          The price is typed on the line after it is added, where the calculator is too.
        </p>
      </form>
    </Dialog>
  );
}
