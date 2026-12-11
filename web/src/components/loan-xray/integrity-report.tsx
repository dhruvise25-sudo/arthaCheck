import type { IntegrityReport } from "@/lib/m8-types";

const rules = [
  ["RBI/2024-25/18", "12663", "2024-10-01", "New covered retail and MSME term loans · KFS disclosures"],
  ["RBI/2025-26/64", "12878", "2026-01-01", "Sanction or renewal from this date · verify lender category, purpose, rate type and applicable limits before assessing exit fees"],
  ["RBI/2025-26/36", "12848", "2025-05-08", "Covered digital loans · check cooling-off terms"],
];

function amount(value: number | null, percent = false) {
  if (value == null) return "Unspecified";
  return percent ? value.toFixed(2) + "%" : "₹" + value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function IntegrityPanel({ report }: { report: IntegrityReport }) {
  const count = (status: string) => report.findings.filter(row => row.status === status).length;
  return (
    <section className="space-y-4 border-b border-hairline p-5 text-sm text-ink sm:p-7">
      <h2 className="font-serif text-3xl">Financial Integrity Report</h2>
      {report.state === "partial" && <p>Partial document · confirm missing terms before calculating.</p>}
      <p>{count("verified")} verified · {count("potential_discrepancy")} discrepancies · {count("insufficient_information")} inconclusive</p>
      {report.confirmed && <details>
        <summary className="cursor-pointer py-4">Confirmed figures and original disclosures</summary>
        {Object.entries(report.confirmed).map(([key, value]) => (
          <p key={key} className="font-mono tabular-nums">{key.replaceAll("_", " ")} · disclosed {report.disclosed?.[key] ?? "unspecified"} · confirmed {value ?? "unspecified"}</p>
        ))}
      </details>}
      {report.nominalApr != null && <p>Independent nominal APR · {amount(report.nominalApr, true)}</p>}
      {report.fees.map(fee => <div key={fee.category}>
        <strong>{fee.category} · {amount(fee.amount)}</strong> · GST {fee.treatment} · added {amount(fee.tax)}
        {fee.evidence && <blockquote className="break-words text-muted-ink">{fee.evidence.page && <>Page {fee.evidence.page} · </>}{fee.evidence.snippet}</blockquote>}
      </div>)}
      {report.findings.map(row => <details key={row.title} className="border-t border-hairline">
        <summary className="cursor-pointer py-4 font-medium">{row.title} · {row.status === "insufficient_information" ? "inconclusive" : row.status.replaceAll("_", " ")}</summary>
        <p className="font-mono tabular-nums">Disclosed {amount(row.disclosed, row.title.includes("%"))} · Computed {amount(row.computed, row.title.includes("%"))}</p>
        <p>{row.method}</p>
        {row.evidence && <blockquote className="break-words text-muted-ink">{row.evidence.page && <>Page {row.evidence.page} · </>}{row.evidence.snippet}</blockquote>}
      </details>)}
      <h3 className="font-semibold">Questions to ask before signing</h3>
      <ul className="list-disc pl-5">{report.findings.map(row => row.question && <li key={row.title}>{row.question}</li>)}</ul>
      <details><summary className="cursor-pointer py-4 font-semibold">Exit conditions and RBI references</summary>
        {Object.entries(report.exits).map(([key, value]) => <p key={key}>{key} · {value || "Unspecified"}</p>)}
        <p className="my-3">Applicability requires confirmation · references reviewed 11 December 2026</p>
        {rules.map(([id, code, date, scope]) => <p className="mb-2" key={id}><a className="underline" href={"https://www.rbi.org.in/Scripts/" + (code === "12848" ? "BS_ViewMasDirections" : "NotificationUser") + ".aspx?Id=" + code}>{id}</a> · {date} · {scope}</p>)}
      </details>
    </section>
  );
}
