import { Trans, useLingui } from "@lingui/react/macro";
import { Card, CardContent } from "@marquekey/ui/card.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInstanceSettings } from "./platform.queries.ts";

export function PublicUrlSection() {
  const { t } = useLingui();
  const settings = useInstanceSettings();
  const publicUrl = settings.data?.publicUrl;
  return (
    <FormSection
      title={t`Public address`}
      description={
        <Trans>
          Links in emails, the default license server of every product and the sign-in callbacks use this address.
        </Trans>
      }
    >
      {publicUrl ? (
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <code translate="no" className="min-w-0 break-all font-mono text-sm">
                {publicUrl}
              </code>
              <CopyButton value={publicUrl} label={t`Copy the public address`} />
            </div>
            <p className="text-muted-foreground text-sm">
              <Trans>
                It comes from MARQUEKEY_PUBLIC_URL in the .env of the server. To change it, edit that line, restart the
                server and update the DNS and the OAuth apps; licenses already issued keep working.
              </Trans>
            </p>
          </CardContent>
        </Card>
      ) : (
        <LoadingOrError error={settings.error} />
      )}
    </FormSection>
  );
}
