import { useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import type { GrantState } from "./support-access.queries.ts";

const TONES = {
  active: "success",
  pending: "warning",
  ended: "neutral",
  revoked: "neutral",
  rejected: "neutral",
} as const;

export function GrantStateBadge({ state, pendingLabel }: { state: GrantState; pendingLabel: string }) {
  const { t } = useLingui();
  const labels = {
    pending: pendingLabel,
    active: t`Approved`,
    ended: t`Ended`,
    revoked: t`Revoked`,
    rejected: t`Rejected`,
  };
  return (
    <Badge tone={TONES[state]} hasGlyph>
      {labels[state]}
    </Badge>
  );
}
