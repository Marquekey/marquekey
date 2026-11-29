import { Trans, useLingui } from "@lingui/react/macro";
import { Card, CardContent, CardHeader, CardTitle } from "@marquekey/ui/card.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Switch } from "@marquekey/ui/switch.tsx";
import { TabPanel } from "@marquekey/ui/tabs.tsx";
import { useQuery } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { NOTIFICATIONS_TABS_ID, NotificationsTabs } from "./notifications.components.tsx";
import { noticeTypesQuery, useUpdatePreference } from "./notifications.queries.ts";

export const route = "/notifications/preferences";

export const operation = "notificationTypes.list";

export function Page() {
  const { t } = useLingui();
  const types = useQuery(noticeTypesQuery);
  const update = useUpdatePreference();
  return (
    <>
      <title>{t`Notification preferences`}</title>
      <PageHeader
        icon={Bell}
        title={t`Notifications`}
        description={t`Choose what reaches you in the dashboard and by email.`}
      />
      <div className="mb-6">
        <NotificationsTabs value="preferences" />
      </div>
      <FormError error={types.error ?? update.error} />
      {types.isPending && <LoadingOrError error={null} />}
      <TabPanel idBase={NOTIFICATIONS_TABS_ID} value="preferences" className="flex flex-col gap-6">
        {types.data?.groups.map((group) => (
          <Card key={group.id}>
            <CardHeader>
              <CardTitle>{group.name}</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y" aria-label={group.name}>
                {group.types.map((type) => (
                  <li
                    key={type.type}
                    className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 text-sm">
                      <p className="font-medium">{type.description}</p>
                      {!type.isEligible && (
                        <p className="text-muted-foreground text-xs">
                          <Trans>Your role does not receive this notification.</Trans>
                        </p>
                      )}
                      {type.isEligible && type.isMandatory && (
                        <p className="text-muted-foreground text-xs">
                          <Trans>The email cannot be turned off.</Trans>
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-5 text-sm">
                      <span className="flex items-center gap-2">
                        <Trans>In the dashboard</Trans>
                        <Switch
                          label={t`${type.description}: in the dashboard`}
                          checked={type.inApp}
                          disabled={!type.isEligible || update.isPending}
                          onCheckedChange={(inApp) => update.mutate({ eventType: type.type, inApp, email: type.email })}
                        />
                      </span>
                      <span className="flex items-center gap-2">
                        <Trans>Email</Trans>
                        <Switch
                          label={t`${type.description}: email`}
                          checked={type.email}
                          disabled={!type.isEligible || type.isMandatory || update.isPending}
                          onCheckedChange={(email) => update.mutate({ eventType: type.type, inApp: type.inApp, email })}
                        />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </TabPanel>
    </>
  );
}
