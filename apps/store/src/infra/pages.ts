import { collectPages, type PageModule } from "@marquekey/ui/page-modules.ts";

export const pages = collectPages(import.meta.glob<PageModule>("../*/*.page.tsx", { eager: true }));
