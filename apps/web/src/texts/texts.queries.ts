import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export const TEXT_LOCALES = ["en", "es", "pt-BR"] as const;
export type TextLocale = (typeof TEXT_LOCALES)[number];

export interface TextKeyEntry {
  textKey: string;
  overrides: { locale: string; value: string; updatedAt: string }[];
}

export interface TextOverrides {
  maxCharacters: number;
  keys: TextKeyEntry[];
}

export const TEXTS_KEY = ["texts"] as const;

export const textsQuery = (productId: string | null) =>
  queryOptions({
    queryKey: [...TEXTS_KEY, productId],
    queryFn: () => api<TextOverrides>("GET", `/v1/text-overrides${productId ? `?productId=${productId}` : ""}`),
  });
