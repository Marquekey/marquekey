import { Trans, useLingui } from "@lingui/react/macro";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { CircleX } from "lucide-react";
import { ContactLink } from "../infra/unavailable.tsx";

export const route = "/pay/canceled";

export function Page() {
  const { t } = useLingui();
  return (
    <EmptyState
      isPageTitle
      icon={CircleX}
      title={t`The payment was not completed`}
      description={
        <Trans>
          Nothing was charged. Open the link from your email again to pay, or contact us if it stopped working.
        </Trans>
      }
      action={<ContactLink />}
    />
  );
}
