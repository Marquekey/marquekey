import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const BUILT_WITH_SOURCES = ["cloud", "enterprise", "contact", "own"] as const;

const PUBLIC_DIRECTORY = join(process.cwd(), "public");

const publicFile = z
  .string()
  .refine((value) => value.startsWith("/built-with/") && existsSync(join(PUBLIC_DIRECTORY, value)), {
    message: "the logo file must exist in public/built-with",
  });

const logoSchema = z.strictObject({
  light: publicFile,
  dark: publicFile.optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
  });

export const builtWithEntrySchema = z.strictObject({
  name: z.string().trim().min(1),
  url: z.url().refine((value) => new URL(value).protocol === "https:"),
  listingAllowed: z.literal(true),
  liveSaleConfirmedAt: isoDay.optional(),
  source: z.enum(BUILT_WITH_SOURCES),
  logo: logoSchema.optional(),
  ownProduct: z.literal(true).optional(),
});

export const hostKey = (url: string) => new URL(url).host.toLowerCase().replace(/^www\./, "");

export const builtWithSchema = z.array(builtWithEntrySchema).superRefine((entries, context) => {
  const names = new Set<string>();
  const hosts = new Set<string>();
  entries.forEach((entry, index) => {
    if (entry.ownProduct !== true && entry.liveSaleConfirmedAt === undefined) {
      context.addIssue({
        code: "custom",
        path: [index, "liveSaleConfirmedAt"],
        message: "an external vendor needs its live sale date",
      });
    }
    if ((entry.ownProduct === true) !== (entry.source === "own")) {
      context.addIssue({ code: "custom", path: [index, "source"], message: "ownProduct and source own go together" });
    }
    const name = entry.name.trim().toLowerCase();
    const host = hostKey(entry.url);
    if (names.has(name) || hosts.has(host)) {
      context.addIssue({ code: "custom", path: [index], message: `duplicate vendor ${entry.name}` });
    }
    names.add(name);
    hosts.add(host);
  });
});

export type BuiltWithEntry = z.infer<typeof builtWithEntrySchema>;

export function externalVendors(list: readonly BuiltWithEntry[]): BuiltWithEntry[] {
  return list.filter((entry) => entry.ownProduct !== true);
}

const entries: unknown[] = [];

export const builtWith: readonly BuiltWithEntry[] = builtWithSchema.parse(entries);
