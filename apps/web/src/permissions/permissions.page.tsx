import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import type { NavEntry } from "../infra/pages.ts";
import type { Role } from "../infra/session.ts";
import { roleDescription, roleLabel } from "../roles/roles.labels.ts";
import { type PermissionLevel, permissionsQuery } from "./permissions.queries.ts";

export const route = "/organization/roles";

export const nav: NavEntry = { section: "organization", label: msg`Roles`, icon: ShieldCheck };

type Level = PermissionLevel;

const FIXED: Exclude<Role, "none">[] = ["owner", "admin", "developer", "sales", "support", "viewer"];

export function Page() {
  const { t, i18n } = useLingui();
  const catalog = useQuery(permissionsQuery);
  const levelLabel: Record<Level, string> = {
    full: t`Full`,
    test: t`Test only`,
    read: t`Read`,
    none: t`None`,
  };
  const permissions = catalog.data?.permissions ?? [];
  return (
    <>
      <title>{t`Roles`}</title>
      <PageHeader
        icon={ShieldCheck}
        title={t`Roles`}
        description={t`Fixed roles of the vendor. "Test only" means full access in test mode and read access in live.`}
      />
      <dl className="mb-6 grid gap-3 sm:grid-cols-2">
        {FIXED.map((role) => (
          <div key={role} className="rounded-xl border bg-card p-4">
            <dt className="font-semibold">{i18n._(roleLabel(role))}</dt>
            <dd className="mt-1 text-pretty text-muted-foreground text-sm">{i18n._(roleDescription(role))}</dd>
          </div>
        ))}
      </dl>
      <Table label={t`Permissions by role`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Permission</Trans>
            </Th>
            {FIXED.map((role) => (
              <Th key={role}>{i18n._(roleLabel(role))}</Th>
            ))}
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={FIXED.length + 1}
            isLoading={catalog.isPending}
            error={catalog.error}
            isEmpty={permissions.length === 0}
            emptyIcon={ShieldCheck}
            emptyTitle={t`No permissions`}
          />
          {permissions.map((permission) => (
            <TableRow key={permission.name}>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {permission.name}
                </code>
              </Td>
              {FIXED.map((role) => (
                <Td key={role} className={permission.levels[role] === "none" ? "text-muted-foreground" : undefined}>
                  {levelLabel[permission.levels[role]]}
                </Td>
              ))}
            </TableRow>
          ))}
        </tbody>
      </Table>
    </>
  );
}
