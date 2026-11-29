import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { ConfirmNameDialog } from "@marquekey/ui/dialog.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate, formatDateOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Ban,
  FileCheck,
  Handshake,
  KeyRound,
  Pause,
  Play,
  Server,
  ShieldOff,
  Users,
} from "lucide-react";
import { useId, useState } from "react";
import { useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { useAllows, useSubject } from "../../infra/can.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { useMode } from "../../infra/mode.ts";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { ChangePlanDialog, MembersDialog, NewResellerDialog } from "./resellers.dialogs.tsx";
import { RESELLERS_KEY, type Reseller, type ResellerStatus, resellersQuery } from "./resellers.queries.ts";
import { EmissionReportsDialog } from "./resellers.reports.tsx";
import { ServerDialog } from "./resellers.server.tsx";

export const route = "/sales/resellers";

export const permission: Permission = "resellers:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Resellers`,
  icon: Handshake,
  capability: "resellers.issuers",
};

type Transition = "suspend" | "resume" | "end";

const STATUS_TONES = {
  pending_certificate: "warning",
  active: "success",
  suspended: "warning",
  ended: "neutral",
} as const satisfies Record<ResellerStatus, string>;

function useStatusLabels(): Record<ResellerStatus, string> {
  const { t } = useLingui();
  return {
    pending_certificate: t`Waiting for its certificate`,
    active: t`Selling`,
    suspended: t`Suspended`,
    ended: t`Ended`,
  };
}

function ResellerRow({
  reseller,
  isLocked,
  onMembers,
  onReports,
  onChangePlan,
  onServer,
}: {
  reseller: Reseller;
  isLocked: boolean;
  onMembers: () => void;
  onReports: () => void;
  onChangePlan: () => void;
  onServer: () => void;
}) {
  const { t } = useLingui();
  const statusLabels = useStatusLabels();
  const canSuspend = useAllows("resellers.suspend", reseller.productId);
  const canResume = useAllows("resellers.resume", reseller.productId);
  const canEnd = useAllows("resellers.end", reseller.productId);
  const canChangePlan = useAllows("resellers.changePlan", reseller.productId);
  const canServe = useAllows("resellers.installCertificate", reseller.productId);
  const canSign = useAllows("resellers.createIssuer", reseller.productId);
  const canRevoke = useAllows("resellers.revokeIssuer", reseller.productId);
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const revokeId = useId();
  const [pending, setPending] = useState<Transition | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
  const transition = useMutation({
    mutationFn: (to: Transition) => api("POST", `/v1/resellers/${reseller.id}/${to}`),
    onSuccess: async () => {
      setPending(null);
      await refresh();
    },
  });
  const sign = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/resellers/${reseller.id}/issuers`)),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (kid: string) => withReauth(() => api("POST", `/v1/resellers/${reseller.id}/issuers/${kid}/revoke`)),
    onSuccess: refresh,
  });
  const isTenant = reseller.topology === "tenant";
  const actions: RowAction[] = [
    { label: t`People`, icon: Users, onSelect: onMembers },
    { label: t`Emission reports`, icon: FileCheck, onSelect: onReports },
    ...(canServe && !isTenant && reseller.status !== "ended"
      ? [{ label: t`Server and certificate`, icon: Server, onSelect: onServer }]
      : []),
    ...(canChangePlan && !isLocked && reseller.planId !== null && reseller.status !== "ended"
      ? [{ label: t`Change plan`, icon: ArrowRightLeft, onSelect: onChangePlan }]
      : []),
    ...(canSign && isTenant && !isLocked && reseller.status !== "ended"
      ? [
          {
            label: reseller.issuer ? t`Sign a new issuer` : t`Sign its issuer`,
            icon: KeyRound,
            onSelect: () => sign.mutate(),
          },
        ]
      : []),
    ...(canSuspend && reseller.status === "active"
      ? [{ label: t`Suspend`, icon: Pause, onSelect: () => setPending("suspend") }]
      : []),
    ...(canResume && reseller.status === "suspended" && !isLocked
      ? [{ label: t`Resume`, icon: Play, onSelect: () => setPending("resume") }]
      : []),
    ...(canEnd && reseller.status !== "ended"
      ? [{ label: t`End`, icon: Ban, isDestructive: true, onSelect: () => setPending("end") }]
      : []),
    ...(canRevoke && reseller.issuer
      ? [{ label: t`Revoke its issuer`, icon: ShieldOff, isDestructive: true, onSelect: () => setIsRevoking(true) }]
      : []),
  ];
  const endDescription = () => {
    if (isTenant) {
      return t`It never sells again and its subscriptions stop renewing at the end of their period. Each license lasts until its contract ends; perpetual ones keep working.`;
    }
    if (reseller.cutoffAt) {
      const cutoff = formatDate(reseller.cutoffAt);
      return t`It never sells again and its certificate is not renewed nor certified again. The licenses its server sold stop working on ${cutoff}, when its last certificate and its grace end.`;
    }
    return t`It never sells again and its certificate is not renewed nor certified again. The licenses its server sold stop working when its last certificate and its grace end.`;
  };
  const confirmations: Record<Transition, { title: string; description: string; label: string }> = {
    suspend: {
      title: t`Suspend ${reseller.name}?`,
      description: t`It stops selling and issuing new licenses. Licenses it already sold keep refreshing and renewing.`,
      label: t`Suspend`,
    },
    resume: {
      title: t`Resume ${reseller.name}?`,
      description: t`It sells and issues licenses again.`,
      label: t`Resume`,
    },
    end: {
      title: t`End ${reseller.name}?`,
      description: endDescription(),
      label: t`End reseller`,
    },
  };
  const confirmation = pending ? confirmations[pending] : null;
  return (
    <TableRow>
      <Td>
        <span className="block font-medium">{reseller.name}</span>
        <span className="block text-muted-foreground text-xs" translate="no">
          {reseller.slug}
        </span>
        <FormError error={sign.error ?? revoke.error} />
      </Td>
      <Td>
        <Badge tone={STATUS_TONES[reseller.status]} hasGlyph>
          {statusLabels[reseller.status]}
        </Badge>
      </Td>
      <Td className="text-muted-foreground text-sm">
        {isTenant ? <Trans>On this server</Trans> : <Trans>Own server</Trans>}
      </Td>
      <Td className="text-sm tabular-nums">
        {reseller.issuer?.status === "active" ? (
          formatDateOrNever(reseller.issuer.exp)
        ) : (
          <span className="text-muted-foreground">
            <Trans>No certificate</Trans>
          </span>
        )}
      </Td>
      <Td className="text-muted-foreground text-sm">
        {reseller.vendorAccess === "full" ? <Trans>Full detail</Trans> : <Trans>Totals only</Trans>}
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${reseller.name}`} actions={actions} />
        <ConfirmDialog
          open={confirmation !== null}
          onClose={() => setPending(null)}
          title={confirmation?.title ?? ""}
          description={confirmation?.description}
          confirmLabel={confirmation?.label ?? ""}
          onConfirm={() => pending && transition.mutate(pending)}
          isPending={transition.isPending}
          error={transition.error}
        />
        <ConfirmNameDialog
          open={isRevoking}
          onClose={() => setIsRevoking(false)}
          title={t`Revoke the issuer of ${reseller.name}?`}
          label={t`Type ${reseller.slug} to confirm`}
          inputId={revokeId}
          submitLabel={t`Revoke issuer`}
          expected={reseller.slug}
          onConfirm={() => reseller.issuer && revoke.mutate(reseller.issuer.kid)}
        >
          <p className="text-muted-foreground text-sm">
            {isTenant ? (
              <Trans>
                A new issuer is signed first, so instances online get a new document in their next refresh. Use this
                only when its key may be exposed.
              </Trans>
            ) : (
              <Trans>
                Its server cannot be reached from here: only instances that read your revocation list stop, without
                grace. The rest keep working until its certificate and grace end. To reach them, set your server in your
                product and keep these certificates short.
              </Trans>
            )}
          </p>
        </ConfirmNameDialog>
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const canCreate = useAllows("resellers.create");
  const { isReseller } = useSubject();
  const isLocked = useCapabilityGate("resellers.issuers").isLocked;
  const resellers = useInfiniteQuery(resellersQuery(mode));
  const items = itemsOf(resellers.data);
  const [isCreating, setIsCreating] = useState(false);
  const [members, setMembers] = useState<Reseller | null>(null);
  const [reportsId, setReportsId] = useState<string | null>(null);
  const [changing, setChanging] = useState<Reseller | null>(null);
  const [serving, setServing] = useState<Reseller | null>(null);
  return (
    <>
      <title>{t`Resellers`}</title>
      <PageHeader
        icon={Handshake}
        title={t`Resellers`}
        description={
          isReseller
            ? t`Your reseller account: the people who work in it and the emission reports you send.`
            : t`Partners that sell your product with their own brand and issuer. Their customers never see you.`
        }
        actions={
          canCreate && !isLocked ? (
            <Button onClick={() => setIsCreating(true)}>
              <Trans>New reseller</Trans>
            </Button>
          ) : null
        }
      />
      {isLocked && (
        <Notice tone="warning">
          <Trans>
            Your Marquekey license does not include resellers. The ones you have keep serving their customers; you
            cannot add new ones.
          </Trans>
        </Notice>
      )}
      <Table label={t`Resellers`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Reseller</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Runs</Trans>
            </Th>
            <Th>
              <Trans>Certificate until</Trans>
            </Th>
            <Th>
              <Trans>You see</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={6}
            isLoading={resellers.isPending}
            error={resellers.error}
            isEmpty={items.length === 0}
            emptyIcon={Handshake}
            emptyTitle={t`No resellers in this mode`}
            emptyDescription={t`Add a partner to let it sell this product under its own brand.`}
          />
          {items.map((reseller) => (
            <ResellerRow
              key={reseller.id}
              reseller={reseller}
              isLocked={isLocked}
              onMembers={() => setMembers(reseller)}
              onReports={() => setReportsId(reseller.id)}
              onChangePlan={() => setChanging(reseller)}
              onServer={() => setServing(reseller)}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={resellers} />
      <NewResellerDialog open={isCreating} onClose={() => setIsCreating(false)} />
      <MembersDialog reseller={members} isLocked={isLocked} onClose={() => setMembers(null)} />
      <EmissionReportsDialog resellerId={reportsId} onClose={() => setReportsId(null)} />
      <ChangePlanDialog reseller={changing} onClose={() => setChanging(null)} />
      <ServerDialog reseller={serving} isLocked={isLocked} onClose={() => setServing(null)} />
    </>
  );
}
