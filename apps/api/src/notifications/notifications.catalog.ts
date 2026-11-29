import type { NoticeEntry } from "@marquekey/platform/entries";
import { NOTICES } from "@marquekey/platform/notices";
import type { z } from "zod";

export type NoticeType = keyof typeof NOTICES;

export const NOTICE_TYPES = Object.keys(NOTICES).sort() as NoticeType[];

export type DataOf<T extends NoticeType> = z.infer<(typeof NOTICES)[T]["dataSchema"]>;

export function noticeEntry(type: string): NoticeEntry | null {
  return Object.hasOwn(NOTICES, type) ? (NOTICES[type as NoticeType] as NoticeEntry) : null;
}
