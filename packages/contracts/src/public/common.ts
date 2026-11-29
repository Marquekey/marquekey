import { z } from "zod";

const NAME_MAX_LENGTH = 200;
const SLUG_MAX_LENGTH = 64;
const TEXT_MAX_LENGTH = 2_000;
const LANGUAGE_TAG_MAX_LENGTH = 35;

export const publicUrlSchema = z.url({ protocol: /^https?$/ });
export const publicSlugSchema = z.string().min(1).max(SLUG_MAX_LENGTH);
export const displayNameSchema = z.string().min(1).max(NAME_MAX_LENGTH);
export const displayTextSchema = z.string().max(TEXT_MAX_LENGTH);
export const languageTagSchema = z
  .string()
  .max(LANGUAGE_TAG_MAX_LENGTH)
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/);
export const localizedLabelsSchema = z.record(languageTagSchema, displayNameSchema);
