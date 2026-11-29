import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { AUTH_POLICY_KEY, authPolicyQuery, type Policy } from "./users.queries.ts";

export const route = "/organization/security";

export const permission: Permission = "users:manage";

export const nav: NavEntry = { section: "organization", label: msg`Sign-in policy`, icon: LockKeyhole };

const toNumberOrNull = (value: string) => (value.trim() === "" ? null : Number(value));

function PolicyForm({ policy }: { policy: Policy }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const maxAgeId = useId();
  const idleId = useId();
  const [maxAge, setMaxAge] = useState(policy.sessionMaxAgeHours?.toString() ?? "");
  const [idle, setIdle] = useState(policy.sessionIdleMinutes?.toString() ?? "");
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", "/v1/auth-policy", {
          sessionMaxAgeHours: toNumberOrNull(maxAge),
          sessionIdleMinutes: toNumberOrNull(idle),
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AUTH_POLICY_KEY }),
  });
  return (
    <FormCard
      id="auth-policy"
      label={t`Session limits`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <Button type="submit" isLoading={save.isPending}>
          <Trans>Save limits</Trans>
        </Button>
      }
    >
      <Field
        label={t`Maximum session length, in hours`}
        htmlFor={maxAgeId}
        error={fieldMessageOf(save.error, "sessionMaxAgeHours")}
        hint={t`Empty uses the instance limit of ${policy.instance.sessionMaxAgeHours} hours.`}
      >
        <Input
          id={maxAgeId}
          type="number"
          inputMode="numeric"
          autoComplete="off"
          min={1}
          max={policy.instance.sessionMaxAgeHours}
          value={maxAge}
          onChange={(event) => setMaxAge(event.target.value)}
        />
      </Field>
      <Field
        label={t`Sign out after inactivity, in minutes`}
        htmlFor={idleId}
        error={fieldMessageOf(save.error, "sessionIdleMinutes")}
        hint={t`Empty uses the instance limit of ${policy.instance.sessionIdleMinutes} minutes.`}
      >
        <Input
          id={idleId}
          type="number"
          inputMode="numeric"
          autoComplete="off"
          min={5}
          max={policy.instance.sessionIdleMinutes}
          value={idle}
          onChange={(event) => setIdle(event.target.value)}
        />
      </Field>
      {save.isSuccess && (
        <Notice>
          <Trans>Saved. Longer sessions sign in again the next time they open the dashboard.</Trans>
        </Notice>
      )}
      <FormError error={save.error} />
    </FormCard>
  );
}

function PolicySummary({ policy }: { policy: Policy }) {
  const { t } = useLingui();
  const maxAge = policy.sessionMaxAgeHours ?? policy.instance.sessionMaxAgeHours;
  const idle = policy.sessionIdleMinutes ?? policy.instance.sessionIdleMinutes;
  return (
    <section aria-label={t`Session limits`} className="flex flex-col gap-4 rounded-lg border p-4">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">
          <Trans>Maximum session length</Trans>
        </dt>
        <dd className="tabular-nums">{t`${maxAge} hours`}</dd>
        <dt className="text-muted-foreground">
          <Trans>Sign out after inactivity</Trans>
        </dt>
        <dd className="tabular-nums">{t`${idle} minutes`}</dd>
      </dl>
      <Notice>
        <Trans>Only the owner changes the sign-in policy.</Trans>
      </Notice>
    </section>
  );
}

export function Page() {
  const { t } = useLingui();
  const policy = useQuery(authPolicyQuery);
  const canEdit = useAllows("authPolicy.update");
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <title>{t`Sign-in policy`}</title>
      <PageHeader
        icon={LockKeyhole}
        title={t`Sign-in policy`}
        description={t`Every member signs in with a second factor. You can also shorten how long their sessions last.`}
      />
      {policy.data && canEdit && (
        <LiveWrites>
          <PolicyForm policy={policy.data} />
        </LiveWrites>
      )}
      {policy.data && !canEdit && <PolicySummary policy={policy.data} />}
      {!policy.data && <LoadingOrError error={policy.error} />}
    </div>
  );
}
