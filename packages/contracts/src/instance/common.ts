import { z } from "zod";
import { nonNegativeSafeIntegerSchema, PRINTABLE_ASCII } from "../primitives.ts";

export const JWS_MAX_BYTES = 65_536;
export const BUNDLE_MAX_BYTES = 196_608;
const VERSION_MAX_BYTES = 64;
const BASE64URL_16_BYTES = /^[A-Za-z0-9_-]{21}[AQgw]$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export const jwsSchema = z.string().min(1).max(JWS_MAX_BYTES);
export const bundleSchema = z.string().min(1).max(BUNDLE_MAX_BYTES);
export const instanceVersionSchema = z.string().max(VERSION_MAX_BYTES).regex(PRINTABLE_ASCII);
export const nonceSchema = z.string().regex(BASE64URL_16_BYTES);
export const sha256HexSchema = z.string().regex(SHA256_HEX);
export const positiveIntegerSchema = nonNegativeSafeIntegerSchema.min(1);
