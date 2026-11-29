import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import type { UpdatePriority } from "./updates.queries.ts";

const PRIORITY_TAGS: Record<
  Exclude<UpdatePriority, "standard">,
  { label: MessageDescriptor; hint: MessageDescriptor; tone: "destructive" | "warning" }
> = {
  security: {
    label: msg`Security`,
    hint: msg`This release fixes a security issue. Update soon.`,
    tone: "destructive",
  },
  urgent: {
    label: msg`Urgent`,
    hint: msg`This release fixes a serious problem. Update soon.`,
    tone: "warning",
  },
};

export function PriorityTag({ priority }: { priority: UpdatePriority }) {
  const { i18n } = useLingui();
  if (priority === "standard") {
    return null;
  }
  const tag = PRIORITY_TAGS[priority];
  const hint = i18n._(tag.hint);
  return (
    <Badge tone={tag.tone} title={hint}>
      {i18n._(tag.label)}
      <span className="sr-only">: {hint}</span>
    </Badge>
  );
}
