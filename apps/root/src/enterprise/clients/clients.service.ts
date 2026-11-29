import { isDeepStrictEqual } from "node:util";
import { checkBrandAsset } from "@marquekey/brand";
import type { BrandAssetKind } from "@marquekey/db/brands";
import {
  ROOT_CLIENT_SLUG_PATTERN,
  type RootClientAssetSlot,
  type RootClientAssets,
  rootCertificates,
  rootClientAssets,
  rootClientBrandVersions,
  rootClients,
} from "@marquekey/db/root";
import { issuerNameSchema } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { SETTINGS } from "@marquekey/platform/distribution/distribution.settings";
import { newId } from "@marquekey/platform/ids";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { sha256Hex } from "../../infra/auth.ts";
import type { Deps } from "../../infra/context.ts";
import type { Tx } from "../../infra/db.ts";
import { AppError, isForeignKeyViolation, isUniqueViolation } from "../../infra/errors.ts";

type Client = typeof rootClients.$inferSelect;
type Brand = Record<string, unknown>;

const BYTES_PER_KB = 1024;
const IMAGE_MAX_KB = SETTINGS["distribution.brandAssetMaxBytes"].default / BYTES_PER_KB;
const FONT_MAX_KB = SETTINGS["distribution.fontMaxBytes"].default / BYTES_PER_KB;
const ASSET_LIMITS = { logoKb: IMAGE_MAX_KB, faviconKb: IMAGE_MAX_KB, fontKb: FONT_MAX_KB };

export const ClientInputSchema = z.strictObject({
  slug: z.string().regex(new RegExp(ROOT_CLIENT_SLUG_PATTERN)),
  name: issuerNameSchema.pipe(z.string().trim().min(1)),
  brand: z.record(z.string(), z.unknown()),
});

export type ClientInput = z.infer<typeof ClientInputSchema>;

const notFound = () => new AppError("not_found", defineMessage("client not found"));

const kindOf = (slot: RootClientAssetSlot): BrandAssetKind => (slot === "font" ? "font_woff2" : slot);

async function lockClient(tx: Tx, id: string): Promise<Client> {
  const [client] = await tx.select().from(rootClients).where(eq(rootClients.id, id)).for("update");
  if (!client) {
    throw notFound();
  }
  return client;
}

function assertActive(client: Client) {
  if (client.archivedAt) {
    throw new AppError("client_archived", defineMessage("{slug} is archived: unarchive it first"), {
      slug: client.slug,
    });
  }
}

async function currentVersionOf(tx: Tx, client: Client) {
  const [current] = await tx
    .select()
    .from(rootClientBrandVersions)
    .where(
      and(
        eq(rootClientBrandVersions.clientId, client.id),
        eq(rootClientBrandVersions.version, client.currentBrandVersion),
      ),
    );
  if (!current) {
    throw new AppError("internal_error", defineMessage("the current brand version of the client is missing"));
  }
  return current;
}

async function appendBrandVersion(deps: Deps, tx: Tx, client: Client, brand: Brand, assets: RootClientAssets) {
  const version = client.currentBrandVersion + 1;
  await tx
    .insert(rootClientBrandVersions)
    .values({ clientId: client.id, version, brand, assets, createdAt: deps.now() });
  await tx
    .update(rootClients)
    .set({ currentBrandVersion: version, updatedAt: deps.now() })
    .where(eq(rootClients.id, client.id));
}

async function saveClient<T>(work: () => Promise<T>, slug: string): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("client_slug_taken", defineMessage("another client already uses {slug}"), { slug });
    }
    throw error;
  }
}

const ARCHIVED_FILTER = { true: isNotNull(rootClients.archivedAt), false: isNull(rootClients.archivedAt) };

export async function listClients(deps: Deps, filter: { archived?: "true" | "false" | undefined }) {
  const rows = await deps.db
    .select()
    .from(rootClients)
    .where(filter.archived && ARCHIVED_FILTER[filter.archived])
    .orderBy(asc(rootClients.slug));
  return rows.map((client) => ({
    id: client.id,
    slug: client.slug,
    name: client.name,
    brandVersion: client.currentBrandVersion,
    archivedAt: client.archivedAt?.toISOString() ?? null,
    createdAt: client.createdAt.toISOString(),
  }));
}

export async function getClient(deps: Deps, id: string) {
  const [client] = await deps.db.select().from(rootClients).where(eq(rootClients.id, id));
  if (!client) {
    throw notFound();
  }
  const versions = await deps.db
    .select()
    .from(rootClientBrandVersions)
    .where(eq(rootClientBrandVersions.clientId, id))
    .orderBy(desc(rootClientBrandVersions.version));
  const current = versions.find((row) => row.version === client.currentBrandVersion);
  if (!current) {
    throw new AppError("internal_error", defineMessage("the current brand version of the client is missing"));
  }
  const stored = await deps.db
    .select({ sha256: rootClientAssets.sha256, contentType: rootClientAssets.contentType })
    .from(rootClientAssets)
    .where(eq(rootClientAssets.clientId, id));
  const contentTypes = new Map(stored.map((asset) => [asset.sha256, asset.contentType]));
  const signed = await deps.db
    .select()
    .from(rootCertificates)
    .where(eq(rootCertificates.clientId, id))
    .orderBy(desc(rootCertificates.createdAt), desc(rootCertificates.id));
  return {
    id: client.id,
    slug: client.slug,
    name: client.name,
    brandVersion: client.currentBrandVersion,
    archivedAt: client.archivedAt?.toISOString() ?? null,
    createdAt: client.createdAt.toISOString(),
    updatedAt: client.updatedAt.toISOString(),
    brand: current.brand,
    assets: Object.fromEntries(
      Object.entries(current.assets).map(([slot, sha256]) => [
        slot,
        { sha256, contentType: contentTypes.get(sha256) ?? "application/octet-stream" },
      ]),
    ),
    versions: versions.map((row) => ({
      version: row.version,
      assets: row.assets,
      createdAt: row.createdAt.toISOString(),
    })),
    certificates: signed.map((row) => ({
      id: row.id,
      issuerKid: row.issuerKid,
      exp: row.exp.toISOString(),
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function createClient(deps: Deps, input: ClientInput) {
  const now = deps.now();
  const id = newId("rcli_", now);
  await saveClient(
    () =>
      deps.db.transaction(async (tx) => {
        await tx.insert(rootClients).values({
          id,
          slug: input.slug,
          name: input.name,
          currentBrandVersion: 1,
          createdAt: now,
          updatedAt: now,
        });
        await tx
          .insert(rootClientBrandVersions)
          .values({ clientId: id, version: 1, brand: input.brand, assets: {}, createdAt: now });
      }),
    input.slug,
  );
  return getClient(deps, id);
}

export async function updateClient(deps: Deps, id: string, input: ClientInput) {
  await saveClient(
    () =>
      deps.db.transaction(async (tx) => {
        const client = await lockClient(tx, id);
        assertActive(client);
        await tx
          .update(rootClients)
          .set({ slug: input.slug, name: input.name, updatedAt: deps.now() })
          .where(eq(rootClients.id, id));
        const current = await currentVersionOf(tx, client);
        if (!isDeepStrictEqual(current.brand, input.brand)) {
          await appendBrandVersion(deps, tx, client, input.brand, current.assets);
        }
      }),
    input.slug,
  );
  return getClient(deps, id);
}

export async function deleteClient(deps: Deps, id: string) {
  try {
    const deleted = await deps.db.delete(rootClients).where(eq(rootClients.id, id)).returning({ id: rootClients.id });
    if (deleted.length === 0) {
      throw notFound();
    }
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      throw new AppError("client_in_use", defineMessage("the client has certificates: archive it instead"));
    }
    throw error;
  }
}

export async function setClientArchived(deps: Deps, id: string, isArchived: boolean) {
  const updated = await deps.db
    .update(rootClients)
    .set({ archivedAt: isArchived ? deps.now() : null, updatedAt: deps.now() })
    .where(eq(rootClients.id, id))
    .returning({ id: rootClients.id });
  if (updated.length === 0) {
    throw notFound();
  }
  return getClient(deps, id);
}

export async function restoreBrandVersion(deps: Deps, id: string, version: number) {
  await deps.db.transaction(async (tx) => {
    const client = await lockClient(tx, id);
    assertActive(client);
    const [restored] = await tx
      .select()
      .from(rootClientBrandVersions)
      .where(and(eq(rootClientBrandVersions.clientId, id), eq(rootClientBrandVersions.version, version)));
    if (!restored) {
      throw new AppError("not_found", defineMessage("the client has no brand version {version}"), { version });
    }
    await appendBrandVersion(deps, tx, client, restored.brand, restored.assets);
  });
  return getClient(deps, id);
}

export async function putClientAsset(deps: Deps, id: string, slot: RootClientAssetSlot, bytes: Uint8Array) {
  const checked = checkBrandAsset(kindOf(slot), bytes, ASSET_LIMITS);
  if (!checked.ok) {
    throw new AppError("brand_asset_invalid", defineMessage("the asset of slot {slot} is not valid: {reason}"), {
      slot,
      reason: checked.problem,
    });
  }
  const sha256 = sha256Hex(bytes);
  await deps.db.transaction(async (tx) => {
    const client = await lockClient(tx, id);
    assertActive(client);
    await tx
      .insert(rootClientAssets)
      .values({
        clientId: id,
        sha256,
        contentType: checked.contentType,
        bytes: Buffer.from(bytes),
        createdAt: deps.now(),
      })
      .onConflictDoNothing();
    const current = await currentVersionOf(tx, client);
    if (current.assets[slot] !== sha256) {
      await appendBrandVersion(deps, tx, client, current.brand, { ...current.assets, [slot]: sha256 });
    }
  });
  return getClient(deps, id);
}

export async function deleteClientAsset(deps: Deps, id: string, slot: RootClientAssetSlot) {
  await deps.db.transaction(async (tx) => {
    const client = await lockClient(tx, id);
    assertActive(client);
    const current = await currentVersionOf(tx, client);
    if (current.assets[slot] !== undefined) {
      const { [slot]: _, ...assets } = current.assets;
      await appendBrandVersion(deps, tx, client, current.brand, assets);
    }
  });
  return getClient(deps, id);
}

export async function readClientAsset(deps: Deps, id: string, slot: RootClientAssetSlot) {
  const [row] = await deps.db
    .select({ contentType: rootClientAssets.contentType, bytes: rootClientAssets.bytes })
    .from(rootClients)
    .innerJoin(
      rootClientBrandVersions,
      and(
        eq(rootClientBrandVersions.clientId, rootClients.id),
        eq(rootClientBrandVersions.version, rootClients.currentBrandVersion),
      ),
    )
    .innerJoin(
      rootClientAssets,
      and(
        eq(rootClientAssets.clientId, rootClients.id),
        eq(rootClientAssets.sha256, sql`${rootClientBrandVersions.assets} ->> ${slot}`),
      ),
    )
    .where(eq(rootClients.id, id));
  if (!row) {
    throw new AppError("not_found", defineMessage("the client has no asset in slot {slot}"), { slot });
  }
  return { contentType: row.contentType, bytes: new Uint8Array(row.bytes) };
}

export async function activeClient(db: Deps["db"] | Tx, id: string): Promise<Client> {
  const [client] = await db.select().from(rootClients).where(eq(rootClients.id, id));
  if (!client || client.archivedAt) {
    throw new AppError("invalid_client", defineMessage("choose an active client"));
  }
  return client;
}
