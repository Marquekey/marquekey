import type { CSSProperties, ReactNode } from "react";
import { useLicense } from "./context.tsx";
import { labelsFor } from "./labels.ts";

export interface UpgradeButtonProps {
  feature?: string;
  className?: string;
  children?: ReactNode;
}

const STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: "2.75rem",
  padding: "0 1.25rem",
  borderRadius: "var(--mk-radius, 0.5rem)",
  background: "var(--mk-accent, AccentColor)",
  color: "var(--mk-accent-text, AccentColorText)",
  font: "inherit",
  fontWeight: 600,
  textDecoration: "none",
  touchAction: "manipulation",
};

export function UpgradeButton({ feature, className, children }: UpgradeButtonProps) {
  const license = useLicense();
  const href = license.upgradeUrl(feature);
  if (href === null) {
    return null;
  }
  return (
    <a href={href} rel="noopener noreferrer" className={className} style={STYLE}>
      {children ?? labelsFor(license.locale).upgrade}
    </a>
  );
}
