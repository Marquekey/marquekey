import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Notice } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { JsonView } from "../infra/json-view.tsx";
import { daysOf } from "../plans/plans.terms.ts";
import { documentQuery } from "./licenses.queries.ts";

export function LicenseDocument({ licenseId }: { licenseId: string }) {
  const { t } = useLingui();
  const preview = useQuery(documentQuery(licenseId));
  if (!preview.data) {
    return <LoadingOrError error={preview.error} />;
  }
  const data = preview.data;
  return (
    <ListCard
      title={t`Current document`}
      description={t`What an instance would receive right now, decoded. The server signs it with the active issuer when the instance activates or refreshes.`}
    >
      {!data.issuerActive && (
        <Notice tone="warning">
          <Trans>There is no active issuer for this mode, so no document can be signed.</Trans>
        </Notice>
      )}
      {data.clamped.length > 0 && (
        <Notice tone="warning">
          <Trans>Some limits are lower in the document than requested because the issuer certificate caps them:</Trans>{" "}
          {data.clamped
            .map((item) => `${item.limit} (${t`${item.requested ?? t`unlimited`} to ${item.signed}`})`)
            .join(", ")}
        </Notice>
      )}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">
          <Trans>Server address</Trans>
        </dt>
        <dd className="min-w-0 break-all">{data.src}</dd>
        <dt className="text-muted-foreground">
          <Trans>Life</Trans>
        </dt>
        <dd className="flex flex-wrap gap-2">
          <Badge tone="neutral">
            {plural(daysOf(data.lifeSeconds.online), { one: "# day online", other: "# days online" })}
          </Badge>
          <Badge tone="neutral">
            {plural(daysOf(data.lifeSeconds.offline), {
              one: "# day without network",
              other: "# days without network",
            })}
          </Badge>
        </dd>
        <dt className="text-muted-foreground">
          <Trans>Terms digest</Trans>
        </dt>
        <dd>
          <CopyField value={data.termsDigest} />
        </dd>
      </dl>
      <JsonView value={data.claims} label={t`Document claims`} />
    </ListCard>
  );
}
