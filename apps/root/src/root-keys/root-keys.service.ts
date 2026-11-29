import { rootKeys } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import {
  type RootFile,
  type RootSigner,
  RootSigningError,
  readRevocationList,
  readRootFile,
  rootSignerOf,
} from "@marquekey/root-signing";
import { desc, eq } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import type { Tx } from "../infra/db.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";

export type RootKeyRow = typeof rootKeys.$inferSelect;

const ROOT_FILE_ERRORS = {
  shape: defineMessage("the file is not a root backup"),
  keys: defineMessage("the keys of the root backup do not match"),
  edited: defineMessage("the root backup was edited after its root signed it"),
  revocation: defineMessage("the revocation list of the root backup is not signed by its root"),
} as const;

function invalidRootFile(cause: keyof typeof ROOT_FILE_ERRORS) {
  return new AppError("invalid_root_file", ROOT_FILE_ERRORS[cause]);
}

function rootKeyNotFound() {
  return new AppError("not_found", defineMessage("root key not found"));
}

export async function revocationEntries(row: RootKeyRow) {
  if (!row.revocation) {
    return [];
  }
  const list = await readRevocationList(row.revocation, {
    product: row.productId,
    mode: row.mode,
    publicKey: row.publicKey,
  });
  return list.revoked;
}

export async function revokedKids(row: RootKeyRow): Promise<string[]> {
  return (await revocationEntries(row)).map((entry) => entry.kid);
}

async function rootKeyView(row: RootKeyRow) {
  return {
    kid: row.kid,
    vendorId: row.vendorId,
    productId: row.productId,
    mode: row.mode,
    publicKey: row.publicKey,
    subs: row.subs,
    revoked: await revokedKids(row),
    revocationSeq: row.revocationSeq,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listRootKeys(deps: Deps) {
  const rows = await deps.db.select().from(rootKeys).orderBy(desc(rootKeys.createdAt), rootKeys.kid);
  return Promise.all(rows.map(rootKeyView));
}

async function readFile(value: unknown): Promise<RootFile> {
  try {
    return (await readRootFile(value)).file;
  } catch (error) {
    throw invalidRootFile(error instanceof RootSigningError && error.problem ? error.problem : "shape");
  }
}

export async function importRootKey(deps: Deps, input: { file: unknown }) {
  const file = await readFile(input.file);
  const revocation = file.revocation
    ? await readRevocationList(file.revocation, { product: file.product, mode: file.mode, publicKey: file.publicKey })
        .then((list) => ({ token: file.revocation, seq: list.seq }))
        .catch(() => {
          throw invalidRootFile("revocation");
        })
    : null;
  try {
    const [row] = await deps.db
      .insert(rootKeys)
      .values({
        kid: file.kid,
        vendorId: file.vendor,
        productId: file.product,
        mode: file.mode,
        publicKey: file.publicKey,
        privateKey: file.privateKey,
        subs: file.subs,
        subKeys: file.subKeys ?? {},
        revocation: revocation?.token ?? null,
        revocationSeq: revocation?.seq ?? null,
        createdAt: deps.now(),
      })
      .returning();
    return rootKeyView(row as RootKeyRow);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("root_exists", defineMessage("this root is already in the root app"));
    }
    throw error;
  }
}

export async function lockedRootKey(tx: Tx, kid: string): Promise<{ row: RootKeyRow; signer: RootSigner }> {
  const [row] = await tx.select().from(rootKeys).where(eq(rootKeys.kid, kid)).for("update");
  if (!row) {
    throw rootKeyNotFound();
  }
  return { row, signer: await rootSignerOf(row) };
}
