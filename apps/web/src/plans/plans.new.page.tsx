import { useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Layers } from "lucide-react";
import { PlanEditor } from "./plans.editor.tsx";

export const route = "/plans/new";

export const permission: Permission = "plans:manage";

export function Page() {
  const { t } = useLingui();
  return (
    <div className="max-w-3xl">
      <title>{t`New plan`}</title>
      <PageHeader
        icon={Layers}
        title={t`New plan`}
        description={t`Pick what licenses from this plan switch on and cap.`}
      />
      <PlanEditor plan={null} />
    </div>
  );
}
