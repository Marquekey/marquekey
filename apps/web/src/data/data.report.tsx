import { Trans, useLingui } from "@lingui/react/macro";
import { Notice } from "@marquekey/ui/form.tsx";
import type { ImportBlocker, ImportReport } from "./data.queries.ts";

function BlockerNotice({ blocker }: { blocker: ImportBlocker }) {
  const { t } = useLingui();
  const table = blocker.table ?? "";
  const detail = blocker.detail ?? "";
  const where = blocker.line === undefined ? "" : t`Line ${blocker.line}: `;
  const field = blocker.field ? ` (${blocker.field})` : "";
  const texts: Record<ImportBlocker["code"], string> = {
    unreadable: t`The file is not an export of Marquekey, or the key does not open it.`,
    newer_version: t`The export comes from a newer Marquekey. Update this server first.`,
    has_live_licenses: t`This vendor already has live licenses. Import into a new vendor.`,
    stripe_not_connected: t`Some live records need Stripe. Connect Stripe in live mode, then upload the file again.`,
    too_many_rows: t`The file has more rows than your plan imports at once.`,
    id_conflict: t`Some records already exist in this server (${table}). Import into a new vendor.`,
    row_invalid: t`${where}Some records of ${table} are not valid in this server (${detail})${field}.`,
    capability_locked: t`The plan of this vendor does not include ${detail}, which the records of ${table} need.`,
    limit_reached: t`The records of ${table} go over the ${blocker.rows ?? 0} that the plan of this vendor allows.`,
    file_invalid: t`${where}The file cannot be read (${detail})${field}.`,
    product_missing: t`The product ${blocker.ref ?? ""} does not exist in this vendor. Create it first.`,
    key_in_use: t`A license key of the file is already used by another license.`,
    apply_failed: t`The import could not be applied (${detail}). Nothing was changed.`,
    keygen_unreachable: t`Keygen could not be reached. Check the address and try again.`,
    keygen_unauthorized: t`Keygen refused the token. Use a read-only token of that account.`,
    more_issues: t`${blocker.rows ?? 0} more problems are not listed. Fix these first and check the file again.`,
  };
  return <Notice tone="warning">{texts[blocker.code]}</Notice>;
}

export function ReportView({ report }: { report: ImportReport }) {
  const tables = Object.entries(report.tables ?? {}).filter(([, counts]) => counts.rows + counts.skipped > 0);
  const notImported = Object.entries(report.notImported ?? {}).filter(([, entry]) => entry.rows > 0);
  const blockers = report.blockers ?? [];
  return (
    <div className="flex flex-col gap-3">
      {blockers.length > 0 && (
        <ul className="flex flex-col gap-2">
          {blockers.map((blocker, index) => (
            <li key={`${blocker.code}:${blocker.table ?? ""}:${String(index)}`}>
              <BlockerNotice blocker={blocker} />
            </li>
          ))}
        </ul>
      )}
      {tables.length > 0 && (
        <table className="w-full text-sm">
          <caption className="sr-only">
            <Trans>Records per table</Trans>
          </caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1 font-medium">
                <Trans>Table</Trans>
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                <Trans>Imported</Trans>
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                <Trans>Skipped</Trans>
              </th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {tables.map(([table, counts]) => (
              <tr key={table} className="border-t">
                <td className="py-1 font-mono text-xs" translate="no">
                  {table}
                </td>
                <td className="py-1 text-right">{counts.rows}</td>
                <td className="py-1 text-right">{counts.skipped}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {notImported.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="font-medium text-sm">
            <Trans>Not imported</Trans>
          </h3>
          <table className="w-full text-sm">
            <caption className="sr-only">
              <Trans>Tables that are not imported and why</Trans>
            </caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="py-1 font-medium">
                  <Trans>Table</Trans>
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  <Trans>Rows</Trans>
                </th>
                <th scope="col" className="py-1 pl-4 font-medium">
                  <Trans>Reason</Trans>
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {notImported.map(([table, entry]) => (
                <tr key={table} className="border-t align-top">
                  <td className="py-1 font-mono text-xs" translate="no">
                    {table}
                  </td>
                  <td className="py-1 text-right">{entry.rows}</td>
                  <td className="py-1 pl-4 text-muted-foreground">{entry.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
