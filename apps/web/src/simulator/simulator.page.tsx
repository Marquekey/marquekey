import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { SIMULATOR_SCENARIOS } from "@marquekey/platform/simulator/simulator.contract";
import { SETTINGS as SIMULATOR_SETTINGS } from "@marquekey/platform/simulator/simulator.settings";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Card, CardContent } from "@marquekey/ui/card.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows, useCan } from "../infra/can.ts";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { SearchSelect } from "../infra/search-select.tsx";
import { activeLicensesQuery, type License } from "../licenses/licenses.queries.ts";
import { useVendorSettings } from "../settings/settings.queries.ts";
import {
  isOpen,
  type NewSimulatorRun,
  SIMULATOR_KEY,
  type SimulatorRun,
  type SimulatorScenario,
  simulatorRunQuery,
  simulatorRunsQuery,
  usageProfileOf,
} from "./simulator.queries.ts";
import { RunSummary, SCENARIO_LABELS } from "./simulator.summary.tsx";

export const route = "/developers/simulator";

export const permission: Permission = "simulator:run";

export const nav: NavEntry = { section: "developers", label: msg`Simulator`, icon: FlaskConical };

const PROFILES = {
  constant: msg`Constant`,
  growing: msg`Growing`,
  spikes: msg`Spikes`,
  "silent-after": msg`Goes silent after`,
  "offline-every": msg`Offline every`,
};

type ProfileKind = keyof typeof PROFILES;

function NewRun({ onStarted }: { onStarted: (run: SimulatorRun) => void }) {
  const { t, i18n } = useLingui();
  const canRun = useCan("simulator:run");
  const ids = {
    license: useId(),
    key: useId(),
    scenario: useId(),
    instances: useId(),
    minutes: useId(),
    profile: useId(),
    days: useId(),
  };
  const [licenseId, setLicenseId] = useState("");
  const [licenseKey, setLicenseKey] = useState("");
  const [scenario, setScenario] = useState<SimulatorScenario>("activate");
  const [instances, setInstances] = useState(10);
  const [minutes, setMinutes] = useState(1);
  const [profile, setProfile] = useState<ProfileKind>("constant");
  const [days, setDays] = useState(3);
  const vendorSettings = useVendorSettings(useAllows("settings.list"));
  const limitOf = (name: "simulator.maxInstances" | "simulator.maxMinutes") => {
    const value = vendorSettings.data?.settings.find((setting) => setting.name === name)?.value;
    return typeof value === "number" ? value : SIMULATOR_SETTINGS[name].default;
  };
  const maxInstances = limitOf("simulator.maxInstances");
  const maxMinutes = limitOf("simulator.maxMinutes");
  const hasDays = profile === "silent-after" || profile === "offline-every";
  const start = useMutation({
    mutationFn: (input: NewSimulatorRun) => api<SimulatorRun>("POST", "/v1/dev/simulator/runs", input),
    onSuccess: (run) => {
      setLicenseKey("");
      onStarted(run);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start.mutate({
      licenseId,
      licenseKey: licenseKey.trim(),
      scenario,
      instances,
      minutes,
      usageProfile: usageProfileOf(profile, days),
    });
  };
  return (
    <Card>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" aria-label={t`Start a simulator run`}>
          <Field label={t`Test license`} htmlFor={ids.license} error={fieldMessageOf(start.error, "licenseId")}>
            <SearchSelect<License>
              id={ids.license}
              isRequired
              query={activeLicensesQuery}
              value={licenseId}
              onChange={setLicenseId}
              optionLabel={(license) => license.keyPrefix ?? license.id}
              placeholder={t`Choose a license`}
              searchLabel={t`Search licenses`}
            />
          </Field>
          <Field
            label={t`License key`}
            htmlFor={ids.key}
            error={fieldMessageOf(start.error, "licenseKey")}
            hint={t`The simulated instances need it to activate. It is encrypted and erased when the run ends.`}
          >
            <Input
              id={ids.key}
              name="licenseKey"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder="mk_lic_test_…"
              value={licenseKey}
              onChange={(event) => setLicenseKey(event.target.value)}
            />
          </Field>
          <Field label={t`Scenario`} htmlFor={ids.scenario} error={fieldMessageOf(start.error, "scenario")}>
            <Select
              id={ids.scenario}
              value={scenario}
              onChange={(event) => setScenario(event.target.value as SimulatorScenario)}
            >
              {SIMULATOR_SCENARIOS.map((item) => (
                <option key={item} value={item}>
                  {i18n._(SCENARIO_LABELS[item])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t`Usage profile`} htmlFor={ids.profile} hint={t`Each round counts as one day of usage.`}>
            <Select
              id={ids.profile}
              value={profile}
              onChange={(event) => setProfile(event.target.value as ProfileKind)}
            >
              {(Object.keys(PROFILES) as ProfileKind[]).map((item) => (
                <option key={item} value={item}>
                  {i18n._(PROFILES[item])}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t`Instances`}
            htmlFor={ids.instances}
            error={
              instances > maxInstances
                ? t`Use ${plural(maxInstances, { one: "# instance", other: "# instances" })} or fewer.`
                : fieldMessageOf(start.error, "instances")
            }
          >
            <Input
              id={ids.instances}
              name="instances"
              type="number"
              inputMode="numeric"
              min={1}
              max={maxInstances}
              value={instances}
              onChange={(event) => setInstances(Number(event.target.value))}
            />
          </Field>
          <Field
            label={t`Minutes`}
            htmlFor={ids.minutes}
            error={
              minutes > maxMinutes
                ? t`Use ${plural(maxMinutes, { one: "# minute", other: "# minutes" })} or fewer.`
                : fieldMessageOf(start.error, "minutes")
            }
          >
            <Input
              id={ids.minutes}
              name="minutes"
              type="number"
              inputMode="numeric"
              min={1}
              max={maxMinutes}
              value={minutes}
              onChange={(event) => setMinutes(Number(event.target.value))}
            />
          </Field>
          {hasDays && (
            <Field label={t`Days`} htmlFor={ids.days}>
              <Input
                id={ids.days}
                name="days"
                type="number"
                inputMode="numeric"
                min={1}
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
              />
            </Field>
          )}
          <div className="flex flex-col gap-3 sm:col-span-2">
            <FormError error={start.error} />
            <div>
              <Button type="submit" isLoading={start.isPending} disabled={!canRun || licenseId === ""}>
                <Trans>Start run</Trans>
              </Button>
            </div>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const runs = useInfiniteQuery({ ...simulatorRunsQuery(), enabled: mode === "test" });
  const latest = itemsOf(runs.data)[0] ?? null;
  const currentId = selectedId ?? latest?.id ?? null;
  const current = useQuery({ ...simulatorRunQuery(currentId), enabled: mode === "test" && currentId !== null });
  const run = current.data ?? latest;
  const cancel = useMutation({
    mutationFn: (id: string) => api<SimulatorRun>("POST", `/v1/dev/simulator/runs/${id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SIMULATOR_KEY }),
  });
  const isBusy = run !== null && isOpen(run);

  return (
    <>
      <title>{t`Simulator`}</title>
      <PageHeader
        icon={FlaskConical}
        title={t`Simulator`}
        description={t`Run many fake instances against a test license to see how your limits, grace and usage behave. They are deactivated when the run ends.`}
      />
      {mode !== "test" ? (
        <EmptyState
          icon={FlaskConical}
          title={t`The simulator only runs in Test mode`}
          description={t`Switch to Test mode to simulate instances without touching real licenses.`}
        />
      ) : (
        <div className="flex flex-col gap-6">
          {!isBusy && (
            <NewRun
              onStarted={(started) => {
                setSelectedId(started.id);
                queryClient.invalidateQueries({ queryKey: SIMULATOR_KEY });
              }}
            />
          )}
          {run && <RunSummary run={run} onCancel={() => cancel.mutate(run.id)} isCancelling={cancel.isPending} />}
          <FormError error={cancel.error} />
        </div>
      )}
    </>
  );
}
