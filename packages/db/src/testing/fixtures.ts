import { createHash, createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import type { Mode } from "@marquekey/contracts/primitives";
import { formatId, type IdPrefix } from "@marquekey/platform/ids";
import type { Sql } from "postgres";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX_LENGTH = 12;
const TOTP_SECRET_BYTES = 20;
const MLDSA65_PUBLIC_KEY_BYTES = 1952;
const FIXTURE_TIME_BYTES = 6;

export type SeededRandom = {
  bytes(length: number): Buffer;
};

export type Tenant = {
  vendorId: string;
  productId: string;
  mode: Mode;
  resellerId: string | null;
};

export type FixtureSeal = (plaintext: string, aad: string) => Promise<string>;

export type FixtureSealer = (sql: Sql, vendorId: string, plaintext: string, aad: string) => Promise<string>;

export type FixtureContext = {
  readonly sql: Sql;
  readonly random: SeededRandom;
  readonly tenant: Readonly<Tenant>;
  readonly seal?: FixtureSeal;
};

export type Ed25519KeyPair = {
  privateSeed: Buffer;
  publicKey: Buffer;
  privateKeyPem: string;
  publicKeyPem: string;
};

export function seededRandom(seed: string): SeededRandom {
  let counter = 0;
  const bytes = (length: number) => {
    const chunks: Buffer[] = [];
    let produced = 0;
    while (produced < length) {
      const block = createHash("sha256").update(`${seed}:${counter++}`).digest();
      chunks.push(block);
      produced += block.length;
    }
    return Buffer.concat(chunks).subarray(0, length);
  };
  return { bytes };
}

export function fixtureId<P extends IdPrefix>(random: SeededRandom, prefix: P): `${P}${string}` {
  return formatId(prefix, random.bytes(FIXTURE_TIME_BYTES).readUIntBE(0, FIXTURE_TIME_BYTES), random.bytes(16));
}

export function generateEd25519KeyPair(random: SeededRandom): Ed25519KeyPair {
  const privateSeed = random.bytes(32);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, privateSeed]),
    format: "der",
    type: "pkcs8",
  });
  const publicKeyObject = createPublicKey(privateKey);
  const spki = publicKeyObject.export({ format: "der", type: "spki" });
  return {
    privateSeed,
    publicKey: spki.subarray(ED25519_SPKI_PREFIX_LENGTH),
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyPem: publicKeyObject.export({ format: "pem", type: "spki" }).toString(),
  };
}

export function fixtureCompositePublicKey(random: SeededRandom): string {
  const mldsaPublicKey = random.bytes(MLDSA65_PUBLIC_KEY_BYTES);
  return Buffer.concat([mldsaPublicKey, generateEd25519KeyPair(random).publicKey]).toString("base64url");
}

export function generateTotpSecret(random: SeededRandom): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of random.bytes(TOTP_SECRET_BYTES)) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

export function createFixtureContext(
  sql: Sql,
  options: { seed?: string; tenant?: Partial<Tenant>; sealer?: FixtureSealer } = {},
): FixtureContext {
  const seed = options.seed ?? process.env.MARQUEKEY_TEST_SEED ?? randomBytes(16).toString("hex");
  if (!options.seed && !process.env.MARQUEKEY_TEST_SEED) {
    console.info(`MARQUEKEY_TEST_SEED=${seed}`);
  }
  const random = seededRandom(seed);
  const tenant: Tenant = {
    vendorId: options.tenant?.vendorId ?? fixtureId(random, "ven_"),
    productId: options.tenant?.productId ?? fixtureId(random, "prod_"),
    mode: options.tenant?.mode ?? "test",
    resellerId: options.tenant?.resellerId ?? null,
  };
  const { sealer } = options;
  const seal: FixtureSeal | undefined = sealer
    ? (plaintext, aad) => sealer(sql, tenant.vendorId, plaintext, aad)
    : undefined;
  return { sql, random, tenant, ...(seal ? { seal } : {}) };
}

export function withVendor(ctx: FixtureContext, vendorId: string): FixtureContext {
  return { ...ctx, tenant: { ...ctx.tenant, vendorId } };
}

export function withMode(ctx: FixtureContext, mode: Mode): FixtureContext {
  return { ...ctx, tenant: { ...ctx.tenant, mode } };
}

export function withReseller(ctx: FixtureContext, resellerId: string | null): FixtureContext {
  return { ...ctx, tenant: { ...ctx.tenant, resellerId } };
}

export function defineFactory<Row, Overrides = Partial<Row>>(spec: {
  build: (ctx: FixtureContext, overrides: Overrides) => Row;
  insert: (ctx: FixtureContext, row: Row) => Promise<void>;
}) {
  return async (ctx: FixtureContext, overrides: Overrides = {} as Overrides): Promise<Row> => {
    const row = spec.build(ctx, overrides);
    await spec.insert(ctx, row);
    return row;
  };
}
