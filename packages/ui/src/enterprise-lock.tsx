import { Trans, useLingui } from "@lingui/react/macro";
import { Gem, Mail } from "lucide-react";
import type { ReactNode } from "react";
import { Button, buttonVariants } from "./button.tsx";
import { cn } from "./class-names.ts";
import { safeHref } from "./safe-href.ts";

export type EnterpriseLockAudience = "add_license" | "missing_feature" | "expired" | "ask_owner" | "unavailable";

export type EnterpriseLockLinks = {
  contactSales: string | null;
  trial: string | null;
};

export type EnterpriseLockButton = { kind: "trial" } | { kind: "license" } | { kind: "contact_sales"; url: string };

export const NO_LINKS: EnterpriseLockLinks = { contactSales: null, trial: null };

export function enterpriseLockButtons(
  audience: EnterpriseLockAudience,
  rawLinks: EnterpriseLockLinks,
): EnterpriseLockButton[] {
  const links: EnterpriseLockLinks = {
    contactSales: safeHref(rawLinks.contactSales),
    trial: rawLinks.trial,
  };
  const sales = links.contactSales ? [{ kind: "contact_sales", url: links.contactSales } as const] : [];
  if (audience === "add_license") {
    return [...(links.trial ? [{ kind: "trial" } as const] : []), { kind: "license" }, ...sales];
  }
  if (audience === "missing_feature") {
    return sales;
  }
  return audience === "expired" ? [{ kind: "license" }] : [];
}

function ExternalLink({ href, outline, children }: { href: string; outline?: boolean; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ size: "sm", variant: outline ? "outline" : "default" })}
    >
      {children}
    </a>
  );
}

export function EnterpriseLock({
  feature,
  audience,
  links,
  onOpenLicense,
  onManage,
  className,
}: {
  feature: string;
  audience: EnterpriseLockAudience;
  links: EnterpriseLockLinks;
  onOpenLicense: () => void;
  onManage?: () => void;
  className?: string;
}) {
  const { t } = useLingui();
  const buttons = enterpriseLockButtons(audience, links);
  return (
    <section
      aria-label={t`${feature} is an Enterprise feature`}
      className={cn(
        "flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card px-6 py-5 text-center shadow-sm",
        className,
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Gem className="size-5" />
      </span>
      <div>
        <p className="font-semibold">
          <Trans>{feature} is an Enterprise feature</Trans>
        </p>
        <p className="mt-1 text-muted-foreground text-sm">
          {audience === "add_license" && <Trans>Add a license to use it on this instance.</Trans>}
          {audience === "missing_feature" && <Trans>Your license doesn't include it.</Trans>}
          {audience === "expired" && (
            <Trans>Your license expired. Your settings are saved and come back with the license.</Trans>
          )}
          {audience === "ask_owner" && <Trans>Ask the owner of this instance to add it.</Trans>}
          {audience === "unavailable" && <Trans>Not available on this platform.</Trans>}
        </p>
      </div>
      {(buttons.length > 0 || onManage) && (
        <div className="flex flex-wrap justify-center gap-2">
          {buttons.map((button) => {
            if (button.kind === "license") {
              return (
                <Button key="license" size="sm" onClick={onOpenLicense}>
                  <Trans>Go to license</Trans>
                </Button>
              );
            }
            if (button.kind === "trial") {
              return (
                <Button key="trial" size="sm" onClick={onOpenLicense}>
                  <Trans>Start free trial</Trans>
                </Button>
              );
            }
            return (
              <ExternalLink key="sales" href={button.url} outline>
                <Mail />
                <Trans>Contact sales</Trans>
              </ExternalLink>
            );
          })}
          {onManage && (
            <Button size="sm" variant="outline" onClick={onManage}>
              <Trans>Manage what exists</Trans>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
