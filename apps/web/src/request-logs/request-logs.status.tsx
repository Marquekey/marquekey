import { Badge } from "@marquekey/ui/badge.tsx";

function toneOf(status: number) {
  if (status >= 500) {
    return "destructive";
  }
  if (status >= 400) {
    return "warning";
  }
  return "success";
}

export function StatusBadge({ status, code }: { status: number; code: string | null }) {
  return (
    <Badge tone={toneOf(status)} hasGlyph>
      {status}
      {code ? ` ${code}` : ""}
    </Badge>
  );
}
