import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { SlidersHorizontal } from "lucide-react";
import { useCan } from "../infra/can.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useIsCloud } from "../infra/session.ts";
import { SettingsForm } from "../platform/platform.settings.tsx";
import { TestDataPanel } from "../test-data/test-data.panel.tsx";
import { useUpdateVendorSettings, useVendorSettings } from "./settings.queries.ts";
import { VendorSlugSection } from "./settings.slug.tsx";

export const route = "/organization/settings";

export const permission: Permission = "settings:manage";

export const nav: NavEntry = { section: "organization", label: msg`Settings`, icon: SlidersHorizontal };

export function Page() {
  const { t } = useLingui();
  const settings = useVendorSettings();
  const save = useUpdateVendorSettings();
  const canEdit = useCan("settings:manage", "write", "live");
  const canPurge = useCan("roots:manage", "write", "live");
  const canManageVendor = useCan("vendor:manage", "write", "live");
  const isCloud = useIsCloud();
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <title>{t`Settings`}</title>
      <PageHeader
        icon={SlidersHorizontal}
        title={t`Settings`}
        description={t`Defaults for license documents, issuers, activations and retention of this organization. They apply to test and live; plans and licenses can override some of them.`}
      />
      {isCloud && canManageVendor && <VendorSlugSection />}
      {settings.data ? (
        <SettingsForm
          id="vendor-settings"
          label={t`Organization settings`}
          settings={settings.data.settings}
          onSave={(changes) => save.mutate(changes)}
          isSaving={save.isPending}
          error={save.error}
          isSaved={save.isSuccess}
          isEditable={canEdit}
        />
      ) : (
        <LoadingOrError error={settings.error} />
      )}
      {canPurge && <TestDataPanel />}
    </div>
  );
}
