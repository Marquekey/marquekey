import { z } from "zod";

export const DOC_URL_BASE = "https://docs.marquekey.com/errors/";
const ERROR_CODE_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*)?$/;

export function docUrl<C extends string>(code: C): `${typeof DOC_URL_BASE}${C}` {
  return `${DOC_URL_BASE}${code}`;
}

export const errorCodeSchema = z.string().regex(ERROR_CODE_PATTERN);
export const docUrlSchema = z.string().startsWith(DOC_URL_BASE);
