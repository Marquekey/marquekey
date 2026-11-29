import { useLingui } from "@lingui/react/macro";
import type { SaleMode } from "./products.queries.ts";

export function slugOf(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function useSaleModeLabels(): Record<SaleMode, string> {
  const { t } = useLingui();
  return {
    sales_led: t`Through your team`,
    self_service: t`Self-service store`,
    hybrid: t`Both`,
  };
}
