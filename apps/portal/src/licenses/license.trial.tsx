import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hourglass } from "lucide-react";
import { api } from "../infra/api.ts";
import { ownTrialsQuery } from "../infra/queries.ts";
import type { PortalLicense } from "../infra/types.ts";

export function LicenseTrial({ license }: { license: PortalLicense }) {
  const queryClient = useQueryClient();
  const trials = useQuery({ ...ownTrialsQuery, enabled: license.channel === "trial" && license.isManager });
  const trial = trials.data?.data.find((item) => item.licenseId === license.id && item.convertedAt === null);
  const extend = useMutation({
    mutationFn: (id: string) => api("POST", `/v1/store/trials/${encodeURIComponent(id)}/extend`),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ownTrialsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ["license", license.id] }),
        queryClient.invalidateQueries({ queryKey: ["licenses"] }),
      ]);
    },
  });
  if (!trial) {
    return null;
  }
  const endsOn = formatDate(trial.endsAt);
  const hasEnded = new Date(trial.endsAt).getTime() <= Date.now();
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="trial-title">
      <h2 id="trial-title" className="flex items-center gap-2 font-semibold">
        <Hourglass aria-hidden="true" className="size-4 text-ring" />
        <Trans>Your trial</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        {hasEnded ? <Trans>The trial ended on {endsOn}.</Trans> : <Trans>The trial ends on {endsOn}.</Trans>}
      </p>
      {trial.canExtend ? (
        <div>
          <Button variant="outline" size="sm" isLoading={extend.isPending} onClick={() => extend.mutate(trial.id)}>
            {plural(trial.extensionDays, { one: "Extend by # day", other: "Extend by # days" })}
          </Button>
        </div>
      ) : (
        trial.selfExtendedAt && (
          <Notice tone="info">
            <Trans>You already extended this trial. To keep going, upgrade or contact sales.</Trans>
          </Notice>
        )
      )}
      <FormError error={extend.error} />
    </section>
  );
}
