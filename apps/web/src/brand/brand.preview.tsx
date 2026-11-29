import { Trans, useLingui } from "@lingui/react/macro";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { type CSSProperties, useId, useState } from "react";
import type { BrandScheme, Palette } from "./brand.queries.ts";

type Surface = "store" | "portal" | "email";

const FONT_CLASSES: Record<string, string> = {
  inter: "font-sans",
  system: "font-[system-ui]",
  serif: "font-serif",
  mono: "font-mono",
  custom: "font-sans",
};

interface PreviewBrand {
  name: string;
  legalName: string;
  radius: number;
  font: string;
  logo: Record<BrandScheme, string | null>;
}

function Logo({ brand, scheme }: { brand: PreviewBrand; scheme: BrandScheme }) {
  const src = brand.logo[scheme];
  return src ? (
    <img src={src} alt="" className="h-6 max-w-32 object-contain" />
  ) : (
    <span className="font-semibold text-sm">{brand.name}</span>
  );
}

function StoreSample({ palette, brand, scheme }: { palette: Palette; brand: PreviewBrand; scheme: BrandScheme }) {
  const rounded = { borderRadius: `${brand.radius}px` };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Logo brand={brand} scheme={scheme} />
        <span className="text-xs underline" style={{ color: palette.link }}>
          <Trans>My licenses</Trans>
        </span>
      </div>
      <div
        className="flex flex-col gap-3 border p-4"
        style={{ ...rounded, background: palette.card, borderColor: palette.border }}
      >
        <span className="font-semibold">
          <Trans>Pro plan</Trans>
        </span>
        <span className="text-xs" style={{ color: palette["muted-foreground"] }}>
          <Trans>Everything you need to run it in production.</Trans>
        </span>
        <span className="flex items-baseline gap-1">
          <span className="font-semibold text-2xl tabular-nums">$49</span>
          <span className="text-xs" style={{ color: palette["muted-foreground"] }}>
            <Trans>per month</Trans>
          </span>
        </span>
        <span
          className="px-4 py-2 text-center font-medium text-sm"
          style={{ ...rounded, background: palette.primary, color: palette["primary-foreground"] }}
        >
          <Trans>Buy now</Trans>
        </span>
        <span
          className="border px-3 py-2 text-xs"
          style={{ ...rounded, borderColor: palette.input, color: palette["muted-foreground"] }}
        >
          <Trans>Email address</Trans>
        </span>
      </div>
    </div>
  );
}

function PortalSample({ palette, brand, scheme }: { palette: Palette; brand: PreviewBrand; scheme: BrandScheme }) {
  const rounded = { borderRadius: `${brand.radius}px` };
  return (
    <div className="flex flex-col gap-4">
      <Logo brand={brand} scheme={scheme} />
      <div
        className="flex flex-col divide-y border"
        style={{ ...rounded, background: palette.card, borderColor: palette.border }}
      >
        {[
          { key: "a", label: <Trans>Pro, 5 instances</Trans>, ok: true },
          { key: "b", label: <Trans>Starter, 1 instance</Trans>, ok: false },
        ].map((row) => (
          <div
            key={row.key}
            className="flex items-center justify-between gap-2 p-3"
            style={{ borderColor: palette.border }}
          >
            <span className="text-sm">{row.label}</span>
            <span
              className="px-2 py-0.5 text-xs"
              style={{
                borderRadius: `${brand.radius}px`,
                background: row.ok ? palette.accent : palette.muted,
                color: row.ok ? palette["accent-foreground"] : palette["muted-foreground"],
              }}
            >
              {row.ok ? <Trans>Active</Trans> : <Trans>Expired</Trans>}
            </span>
          </div>
        ))}
      </div>
      <span
        className="self-start px-3 py-1.5 text-sm"
        style={{ ...rounded, background: palette.secondary, color: palette["secondary-foreground"] }}
      >
        <Trans>Manage billing</Trans>
      </span>
      <span className="text-xs" style={{ color: palette.destructive }}>
        <Trans>The license could not be renewed.</Trans>
      </span>
    </div>
  );
}

function EmailSample({ palette, brand, scheme }: { palette: Palette; brand: PreviewBrand; scheme: BrandScheme }) {
  const rounded = { borderRadius: `${brand.radius}px` };
  return (
    <div
      className="flex flex-col gap-4 border p-5"
      style={{ ...rounded, background: palette.card, borderColor: palette.border }}
    >
      <Logo brand={brand} scheme={scheme} />
      <span className="font-semibold text-lg">
        <Trans>Your license is ready</Trans>
      </span>
      <span className="text-sm" style={{ color: palette["card-foreground"] }}>
        <Trans>Thanks for your purchase. Download your license key from the link below.</Trans>
      </span>
      <span
        className="self-start px-4 py-2 font-medium text-sm"
        style={{ ...rounded, background: palette.primary, color: palette["primary-foreground"] }}
      >
        <Trans>View license</Trans>
      </span>
      <span
        className="border-t pt-3 text-xs"
        style={{ borderColor: palette.border, color: palette["muted-foreground"] }}
      >
        {brand.legalName || brand.name}
      </span>
    </div>
  );
}

const SAMPLES = { store: StoreSample, portal: PortalSample, email: EmailSample } as const;

export function BrandPreview({ palettes, brand }: { palettes: Record<BrandScheme, Palette>; brand: PreviewBrand }) {
  const { t } = useLingui();
  const [surface, setSurface] = useState<Surface>("store");
  const Sample = SAMPLES[surface];
  const tabsId = useId();
  return (
    <section aria-label={t`Preview`} className="flex flex-col gap-3">
      <Tabs
        label={t`Preview of`}
        idBase={tabsId}
        value={surface}
        onChange={setSurface}
        tabs={[
          { value: "store", label: t`Store` },
          { value: "portal", label: t`Portal` },
          { value: "email", label: t`Email` },
        ]}
      />
      <TabPanel idBase={tabsId} value={surface} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
        {(["light", "dark"] as const).map((scheme) => {
          const palette = palettes[scheme];
          const style: CSSProperties = {
            background: palette.background,
            color: palette.foreground,
            borderColor: palette.border,
          };
          return (
            <figure key={scheme} className="m-0 flex flex-col gap-1.5">
              <figcaption className="text-muted-foreground text-xs">
                {scheme === "light" ? <Trans>Light mode</Trans> : <Trans>Dark mode</Trans>}
              </figcaption>
              <div
                inert
                data-testid={`brand-preview-${scheme}`}
                className={`rounded-xl border p-4 ${FONT_CLASSES[brand.font] ?? "font-sans"}`}
                style={style}
              >
                <Sample palette={palette} brand={brand} scheme={scheme} />
              </div>
            </figure>
          );
        })}
      </TabPanel>
    </section>
  );
}
