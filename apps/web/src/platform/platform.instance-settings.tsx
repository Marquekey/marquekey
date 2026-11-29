import { Trans, useLingui } from "@lingui/react/macro";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInstanceSettings, useUpdateInstanceSettings } from "./platform.queries.ts";
import { SettingsForm } from "./platform.settings.tsx";

export function InstanceSettingsSection() {
  const { t } = useLingui();
  const settings = useInstanceSettings();
  const save = useUpdateInstanceSettings();
  return (
    <FormSection
      title={t`Limits of the instance`}
      description={
        <Trans>
          Rate limits, link lifetimes and retention for every organization on this server. Each value stays inside its
          range.
        </Trans>
      }
    >
      {settings.data ? (
        <SettingsForm
          id="instance-settings"
          label={t`Limits of the instance`}
          settings={settings.data.settings}
          onSave={(changes) => save.mutate(changes)}
          isSaving={save.isPending}
          error={save.error}
          isSaved={save.isSuccess}
        />
      ) : (
        <LoadingOrError error={settings.error} />
      )}
    </FormSection>
  );
}
