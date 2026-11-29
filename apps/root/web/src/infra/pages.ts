import type { MessageDescriptor } from "@lingui/core";
import { collectPages, type PageModule } from "@marquekey/ui/page-modules.ts";

export interface RootPageModule extends PageModule {
  label?: MessageDescriptor;
  order?: number;
}

export const pages = collectPages(import.meta.glob<RootPageModule>("../*/*.page.tsx", { eager: true }));

export const navPages = pages
  .flatMap(({ path, module: { label, order } }) => (label && order !== undefined ? [{ path, label, order }] : []))
  .sort((a, b) => a.order - b.order);
