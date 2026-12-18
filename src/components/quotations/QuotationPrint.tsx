import { forwardRef } from "react";
import { terbilang } from "../../utils/terbilang";
import {
  formatQuantity,
  formatRupiah,
  lineTotal,
  revisionLabel,
} from "../../utils/quotations";
import type { QuotationLine, QuotationRow } from "../../types/quotation.types";

interface QuotationPrintProps {
  quotation: QuotationRow;
  lines: Pick<
    QuotationLine,
    "id" | "description" | "quantity" | "uom" | "unit_price" | "remarks" | "service_type_id"
  >[];
}

const longDate = (iso: string | null | undefined) => {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
};

function InfoRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <tr>
      <td className="qp-label">{label}</td>
      <td className="qp-colon">:</td>
      <td>{value || ""}</td>
    </tr>
  );
}

// The printed quotation: letterhead, header block, one numbered line per work
// detail with its volume, unit, price and total, the typed notes, and a blank
// signature block (signatories are added by hand on the paper copy).
const QuotationPrint = forwardRef<HTMLDivElement, QuotationPrintProps>(
  ({ quotation, lines }, ref) => {
    const workLines = lines.filter((l) => l.service_type_id === null);
    const serviceLines = lines.filter((l) => l.service_type_id !== null);
    const total = lines.reduce((sum, l) => sum + lineTotal(l.quantity, l.unit_price), 0);
    const itemRow = (line: QuotationPrintProps["lines"][number], number: number) => (
      <tr key={line.id}>
        <td className="qp-center">{number}</td>
        <td>
          {line.description}
          {line.remarks ? <div style={{ fontStyle: "italic" }}>{line.remarks}</div> : null}
        </td>
        <td className="qp-num">{formatQuantity(line.quantity)}</td>
        <td className="qp-center">{line.uom || ""}</td>
        <td className="qp-num">{line.unit_price === null ? "TBI" : formatRupiah(line.unit_price)}</td>
        <td className="qp-num">
          {line.unit_price === null ? "-" : formatRupiah(lineTotal(line.quantity, line.unit_price))}
        </td>
      </tr>
    );

    const vessel = quotation.work_order?.vessel;
    const rev = revisionLabel(quotation.revision_no);

    return (
      <div ref={ref} className="qp-root bg-white text-gray-900">
        <style>{`
          .qp-root { font-family: Arial, Helvetica, sans-serif; font-size: 10px; line-height: 1.35; width: 210mm; margin: 0 auto; }
          .qp-root table { border-collapse: collapse; }
          .qp-page { width: 100%; }
          .qp-page thead img, .qp-page tfoot img { display: block; width: 100%; height: auto; max-height: 32mm; }
          .qp-page tbody > tr > td { padding: 0 8mm; }
          .qp-page thead td { padding: 0 8mm 3mm; }
          .qp-page tfoot td { padding: 3mm 8mm 0; }
          .qp-title { text-align: center; font-size: 15px; font-weight: 700; letter-spacing: 0.08em; margin: 3mm 0 0; }
          .qp-number { text-align: center; font-weight: 700; margin: 1mm 0 4mm; }
          .qp-info { width: 100%; margin-bottom: 3mm; }
          .qp-info td { vertical-align: top; padding: 0.4mm 0; }
          .qp-label { width: 30mm; }
          .qp-colon { width: 4mm; }
          .qp-items { width: 100%; }
          .qp-items th, .qp-items td { border: 0.3mm solid #111; padding: 1mm 1.5mm; vertical-align: top; }
          .qp-items th { text-align: center; font-weight: 700; background: #eee; }
          .qp-items thead { display: table-header-group; }
          .qp-items tr { break-inside: avoid; page-break-inside: avoid; }
          .qp-num { text-align: right; white-space: nowrap; }
          .qp-center { text-align: center; }
          .qp-total td { font-weight: 700; background: #f5f5f5; }
          .qp-group td { font-weight: 700; background: #eee; }
          .qp-terms { white-space: pre-wrap; margin-top: 4mm; break-inside: avoid; }
          .qp-sign { width: 100%; margin-top: 6mm; break-inside: avoid; }
          .qp-sign td { width: 50%; text-align: center; vertical-align: top; padding: 0 4mm; }
          .qp-sign .qp-space { height: 22mm; }
          @media print {
            .qp-root { width: 100%; }
          }
        `}</style>
        <table className="qp-page">
          <thead>
            <tr>
              <td>
                <img src="/images/invoice-header.png" alt="Company Header" />
              </td>
            </tr>
          </thead>
          <tfoot>
            <tr>
              <td>
                <img src="/images/invoice-footer.png" alt="Company Footer" />
              </td>
            </tr>
          </tfoot>
          <tbody>
            <tr>
              <td>
                <h1 className="qp-title">QUOTATION</h1>
                <p className="qp-number">
                  NO. {quotation.quotation_number || "-"}
                  {rev ? ` (${rev})` : ""}
                </p>

                <table className="qp-info">
                  <tbody>
                    <tr>
                      <td style={{ width: "52%" }}>
                        <table>
                          <tbody>
                            <InfoRow label="Ship Name / Type" value={vessel?.name} />
                            <InfoRow label="Class" value={quotation.vessel_class} />
                            <InfoRow label="Dock Time" value={quotation.dock_time} />
                            <InfoRow label="Type of work" value={quotation.type_of_work} />
                            <tr>
                              <td colSpan={3} style={{ paddingTop: "2mm", fontWeight: 700 }}>
                                Principal Dimension :
                              </td>
                            </tr>
                            <InfoRow label="Year Built" value={quotation.year_built} />
                            <InfoRow label="Length of Over All" value={quotation.length_overall} />
                            <InfoRow label="Breadth Moulded" value={quotation.breadth_moulded} />
                            <InfoRow label="Depth Moulded" value={quotation.depth_moulded} />
                          </tbody>
                        </table>
                      </td>
                      <td>
                        <table>
                          <tbody>
                            <InfoRow label="Pemilik / Owner" value={quotation.owner_name} />
                            <InfoRow label="Address" value={quotation.owner_address} />
                            <InfoRow label="Attn." value={quotation.attn} />
                            <InfoRow label="Mobile" value={quotation.mobile} />
                            <InfoRow label="Telp" value={quotation.phone} />
                            <InfoRow label="E-mail" value={quotation.email} />
                            <InfoRow label="Cc" value={quotation.cc} />
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  </tbody>
                </table>

                <table className="qp-items">
                  <thead>
                    <tr>
                      <th style={{ width: "8mm" }}>NO</th>
                      <th>URAIAN PEKERJAAN</th>
                      <th style={{ width: "16mm" }}>VOLUME</th>
                      <th style={{ width: "14mm" }}>SATUAN</th>
                      <th style={{ width: "26mm" }}>HARGA</th>
                      <th style={{ width: "30mm" }}>TOTAL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceLines.length > 0 && (
                      <tr className="qp-group">
                        <td colSpan={6}>PEKERJAAN</td>
                      </tr>
                    )}
                    {workLines.map((line, index) => itemRow(line, index + 1))}
                    {serviceLines.length > 0 && (
                      <tr className="qp-group">
                        <td colSpan={6}>GENERAL SERVICE</td>
                      </tr>
                    )}
                    {serviceLines.map((line, index) => itemRow(line, workLines.length + index + 1))}
                    <tr className="qp-total">
                      <td colSpan={5} className="qp-center">
                        TOTAL
                      </td>
                      <td className="qp-num">{formatRupiah(total)}</td>
                    </tr>
                    <tr>
                      <td colSpan={6} style={{ fontWeight: 700 }}>
                        TOTAL AMOUNT # {terbilang(total)} Rupiah #
                      </td>
                    </tr>
                  </tbody>
                </table>

                {quotation.terms ? (
                  <div className="qp-terms">
                    <strong>Noted :</strong>
                    {"\n"}
                    {quotation.terms}
                  </div>
                ) : null}

                <p style={{ textAlign: "right", marginTop: "5mm" }}>
                  {quotation.place ? `${quotation.place}, ` : ""}
                  {longDate(quotation.quotation_date)}
                </p>
                <table className="qp-sign">
                  <tbody>
                    <tr>
                      <td>
                        <strong>APPROVED BY / DISETUJUI OLEH</strong>
                        <div>{quotation.owner_name || ""}</div>
                        <div className="qp-space" />
                        <div>( ..................................... )</div>
                        <div>Owner / Owner surveyor</div>
                      </td>
                      <td>
                        <strong>Regards / Hormat Kami</strong>
                        <div>PT. BAROKAH GALANGAN PERKASA</div>
                        <div className="qp-space" />
                        <div>( ..................................... )</div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  },
);

QuotationPrint.displayName = "QuotationPrint";
export default QuotationPrint;
