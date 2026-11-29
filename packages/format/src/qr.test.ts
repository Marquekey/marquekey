import { describe, expect, test } from "bun:test";
import { encodeBase45 } from "./base45.ts";
import { utf8 } from "./encoding.ts";
import { QR_PREFIX } from "./grammar.ts";
import { publicKeyToJwk } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { createActivationQr, createRefreshQr, decodeRequestQr } from "./qr.ts";
import {
  createActivationRequest,
  createDeactivationRequest,
  createIssuerRequest,
  createRefreshRequest,
  createTrialClaim,
  createTrialRequest,
  verifyActivationRequest,
  verifyRefreshRequest,
} from "./requests.ts";
import { NOW, PRODUCT } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

const LARGEST_ID = `prod_${"Z".repeat(FORMAT_LIMITS.keyBytes - "prod_".length)}`;
const LATEST = Number.MAX_SAFE_INTEGER;

async function instanceKey() {
  const pair = await generateKey();
  return { jwk: publicKeyToJwk(pair.publicKey), privateKey: pair.privateKey };
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(bytes)]).stream() as ReadableStream<BufferSource>;
  return new Uint8Array(await new Response(stream.pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
}

async function qrOf(bytes: Uint8Array): Promise<string> {
  return `${QR_PREFIX}${encodeBase45(await deflateRaw(bytes))}`;
}

function randomText(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((byte) => (byte % 36).toString(36)).join("");
}

function randomKeys(count: number): string[] {
  return Array.from({ length: count }, () => `k${randomText(FORMAT_LIMITS.keyBytes - 1)}`);
}

const FULL_REPORT = {
  hostname: randomText(253),
  version: randomText(64),
  labels: Object.fromEntries(randomKeys(8).map((key) => [key, randomText(64)])),
  usage: Object.fromEntries(randomKeys(32).map((key) => [key, Number.MAX_SAFE_INTEGER])),
};

describe("QR MKQ1 (F 4.10)", () => {
  test("every request typ survives the QR round trip byte for byte", async () => {
    const key = await instanceKey();
    const common = { key, product: PRODUCT, now: NOW };
    const want = { cap: ["license.issue" as const], features: ["*"], limits: {}, mdl: 1, mac: 1 };
    const created = [
      await createActivationRequest({ ...common, mode: "live", credential: { licenseKey: "mk_live_x" }, epoch: 0 }),
      await createRefreshRequest({ ...common, sub: "act_1", epoch: 0 }),
      await createDeactivationRequest({ ...common, sub: "act_1", epoch: 0 }),
      await createTrialRequest({ ...common, epoch: 0, returnUrl: "https://shop.acme.example" }),
      await createTrialClaim({ ...common, nonce: "AAECAwQFBgcICQoLDA0ODw" }),
      await createIssuerRequest({ ...common, mode: "live", want }),
    ];
    for (const { token } of created) {
      const qr = await qrOf(utf8(token));
      expect(qr.startsWith(QR_PREFIX)).toBe(true);
      expect(/^[0-9A-Z $%*+\-./:]+$/.test(qr.slice(QR_PREFIX.length))).toBe(true);
      expect(await decodeRequestQr(qr)).toBe(token);
    }
  });

  test("the largest minimal QR request fits under 1,200 compressed bytes and verifies after decoding", async () => {
    const key = await instanceKey();
    const created = await createActivationQr({
      key,
      product: LARGEST_ID,
      mode: "live",
      credential: { activationCode: "AB7K-9QZX-W2M4" },
      epoch: LATEST,
      takeover: true,
      now: LATEST,
    });
    const compressedLength = ((created.qr.length - QR_PREFIX.length) / 3) * 2;
    expect(compressedLength).toBeLessThan(FORMAT_LIMITS.qrCompressedBytes + 1);
    const token = await decodeRequestQr(created.qr);
    expect(token).toBe(created.token);
    const { claims } = await verifyActivationRequest(token, {
      product: LARGEST_ID,
      mode: "live",
      channel: "file",
      now: LATEST,
    });
    expect(claims.takeover).toBe(true);
    expect(claims.epoch).toBe(LATEST);
  });

  test("a request with every report field at its cap does not fit, and the QR request drops hostname, version, labels and usage", async () => {
    const key = await instanceKey();
    const input = {
      key,
      product: LARGEST_ID,
      mode: "live" as const,
      credential: { licenseKey: "mk_live_x" },
      epoch: 1,
      now: NOW,
      ...FULL_REPORT,
    };
    const full = await createActivationRequest(input);
    expect((await deflateRaw(utf8(full.token))).length).toBeGreaterThan(FORMAT_LIMITS.qrCompressedBytes);
    const minimal = await createActivationQr(input);
    const { claims } = await verifyActivationRequest(await decodeRequestQr(minimal.qr), {
      product: LARGEST_ID,
      mode: "live",
      channel: "file",
      now: NOW,
    });
    expect([claims.hostname, claims.version, claims.labels, claims.usage]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const refresh = await createRefreshQr({
      key,
      product: LARGEST_ID,
      sub: LARGEST_ID,
      epoch: 1,
      now: NOW,
      ...FULL_REPORT,
    });
    const verified = await verifyRefreshRequest(await decodeRequestQr(refresh.qr), {
      product: LARGEST_ID,
      channel: "file",
      now: NOW,
    });
    expect(verified.claims.usage).toBeUndefined();
    expect(verified.fingerprint).toBe(refresh.fingerprint);
  });

  test("a deflate bomb beyond 64 KiB decompressed is too_large; exactly 64 KiB decodes", async () => {
    const bomb = await qrOf(new Uint8Array(FORMAT_LIMITS.qrDecompressedBytes + 1).fill(0x41));
    expect(bomb.length).toBeLessThan(200);
    expect(await codeOf(() => decodeRequestQr(bomb))).toBe("too_large");
    const huge = await qrOf(new Uint8Array(1_000_000).fill(0x41));
    expect(await codeOf(() => decodeRequestQr(huge))).toBe("too_large");
    const atCap = await qrOf(new Uint8Array(FORMAT_LIMITS.qrDecompressedBytes).fill(0x41));
    expect(await decodeRequestQr(atCap)).toHaveLength(FORMAT_LIMITS.qrDecompressedBytes);
  });

  test("an unknown prefix is unsupported_version and a text beyond 1,200 compressed bytes is too_large", async () => {
    const qr = await qrOf(utf8("a.b.c"));
    for (const text of [`MKQ2:${qr.slice(5)}`, `mkq1:${qr.slice(5)}`, qr.slice(5), ""]) {
      expect(await codeOf(() => decodeRequestQr(text))).toBe("unsupported_version");
    }
    expect(await codeOf(() => decodeRequestQr(`${QR_PREFIX}${"0".repeat(1_803)}`))).toBe("too_large");
  });

  test("trailing bytes, a truncated stream, a broken stream, bad base45 or content that is not a JWS are malformed", async () => {
    const plain = await deflateRaw(utf8("a.b.c"));
    const texts = [
      `${QR_PREFIX}${encodeBase45(new Uint8Array([...plain, 0x01, 0x02]))}`,
      `${QR_PREFIX}${encodeBase45(plain.subarray(0, plain.length - 1))}`,
      `${QR_PREFIX}${encodeBase45(new Uint8Array([0xff, 0xff, 0xff]))}`,
      `${QR_PREFIX}`,
      `${QR_PREFIX}bb8`,
      await qrOf(utf8("a.b.c\n")),
      await qrOf(utf8("ñ.b.c")),
    ];
    for (const text of texts) {
      expect(await codeOf(() => decodeRequestQr(text))).toBe("malformed");
    }
    expect(await decodeRequestQr(`${QR_PREFIX}${encodeBase45(plain)}`)).toBe("a.b.c");
  });
});
