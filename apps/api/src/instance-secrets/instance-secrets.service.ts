import { instanceSecrets } from "@marquekey/db/instance";
import { eq } from "drizzle-orm";
import type { Deps, Tx } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";

function aadOf(name: string): string {
  return `instance_secrets:${name}`;
}

export async function readInstanceSecret(
  db: Executor,
  deps: Pick<Deps, "secrets">,
  name: string,
): Promise<string | null> {
  const [row] = await db
    .select({ valueEnc: instanceSecrets.valueEnc })
    .from(instanceSecrets)
    .where(eq(instanceSecrets.name, name));
  return row ? deps.secrets.open(db, "instance", row.valueEnc, aadOf(name)) : null;
}

export async function writeInstanceSecret(tx: Tx, deps: Pick<Deps, "secrets">, name: string, value: string, at: Date) {
  const valueEnc = await deps.secrets.seal(tx, "instance", value, aadOf(name));
  await tx
    .insert(instanceSecrets)
    .values({ name, valueEnc, updatedAt: at })
    .onConflictDoUpdate({ target: instanceSecrets.name, set: { valueEnc, updatedAt: at } });
}
