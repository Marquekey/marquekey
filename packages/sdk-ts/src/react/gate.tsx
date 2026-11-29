import type { CSSProperties, ReactNode } from "react";
import { useLicense } from "./context.tsx";
import { labelsFor } from "./labels.ts";
import { UpgradeButton } from "./upgrade-button.tsx";

export interface GateProps {
  feature: string;
  fallback?: ReactNode;
  children?: ReactNode;
}

const CARD: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "1rem",
  maxWidth: "28rem",
  margin: "0 auto",
  padding: "2rem 1.5rem",
  textAlign: "center",
  borderRadius: "var(--mk-radius, 0.75rem)",
  border: "1px solid var(--mk-border, color-mix(in srgb, CanvasText 20%, transparent))",
  background: "var(--mk-surface, Canvas)",
  color: "var(--mk-text, CanvasText)",
};

const TEXT: CSSProperties = { margin: 0, textWrap: "balance" };

function LockedNotice({ feature }: { feature: string }) {
  const license = useLicense();
  const message = labelsFor(license.locale).notIncluded.replace("{feature}", feature);
  return (
    <section style={CARD} aria-label={message}>
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      <p style={TEXT}>{message}</p>
      <UpgradeButton feature={feature} />
    </section>
  );
}

export function Gate({ feature, fallback, children }: GateProps) {
  const license = useLicense();
  if (license.status === "loading") {
    return null;
  }
  if (license.has(feature)) {
    return children;
  }
  return fallback === undefined ? <LockedNotice feature={feature} /> : fallback;
}
