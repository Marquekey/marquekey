import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type CertificateClaims,
  encodePublicKey,
  formatBundle,
  type LicenseClaims,
  publicKeyToJwk,
  signCertificate,
  signLicense,
  signRevocation,
  thumbprint,
} from "@marquekey/format/sign";
import { verifyActivationRequest } from "@marquekey/format/verify";
import { MARQUEKEY_PRODUCT } from "./marquekey.keys.ts";

export const DAY = 86_400;

interface KeyPair {
  privateKey: CryptoKey;
  publicKey: Uint8Array;
}

async function generateKey(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    privateKey: pair.privateKey,
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

export interface IssuerOptions {
  issuerLifeSeconds?: number;
  issuerGraceSeconds?: number;
}

export interface MarquekeyIssuer {
  publicKey: string;
  url: string;
  issuerSub: string;
  revocation: string | null;
  sign(jkt: string, overrides?: Partial<LicenseClaims>): Promise<string>;
  answer(request: string, channel?: "file" | "network", overrides?: Partial<LicenseClaims>): Promise<string>;
  revokeIssuer(): Promise<void>;
  close(): Promise<void>;
}

export async function startMarquekeyIssuer(now: () => Date, options: IssuerOptions = {}): Promise<MarquekeyIssuer> {
  const seconds = () => Math.floor(now().getTime() / 1000);
  const root = await generateKey();
  const rootKid = await thumbprint(root.publicKey);
  const issuerKey = await generateKey();
  const issuerSub = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M";
  const start = seconds();
  const certificateClaims: CertificateClaims = {
    iss: rootKid,
    sub: issuerSub,
    aud: MARQUEKEY_PRODUCT,
    mod: "live",
    cnf: { jwk: publicKeyToJwk(issuerKey.publicKey) },
    iat: start - DAY,
    nbf: start - DAY,
    exp: start + (options.issuerLifeSeconds ?? 365 * DAY),
    grace: options.issuerGraceSeconds ?? 60 * DAY,
    cap: ["license.issue"],
    features: ["*"],
    limits: {},
    mdl: 400 * DAY,
    mac: 1_000_000,
  };
  const certificate = await signCertificate(certificateClaims, root.privateKey);
  const server = createServer((request, response) => {
    void readBody(request).then(async (body) => {
      const route = (request.url ?? "").split("?")[0]?.replace("/v1/instance/", "");
      const timestamps = {
        renewAfter: new Date((seconds() + DAY) * 1000).toISOString(),
        serverTime: now().toISOString(),
      };
      let status = 200;
      let text = "";
      if (route === "revocations") {
        status = issuer.revocation === null ? 204 : 200;
        text = issuer.revocation ?? "";
      } else if (route === "activate") {
        const { request: signed } = JSON.parse(body) as { request: string };
        status = 201;
        text = JSON.stringify({
          activationId: "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
          bundle: await issuer.answer(signed, "network"),
          ...timestamps,
        });
      } else if (route === "refresh" || route === "heartbeat") {
        text = JSON.stringify({ serverStatus: "active", changed: false, ...timestamps });
      } else if (route === "deactivate") {
        text = JSON.stringify({ deactivatedAt: now().toISOString() });
      } else {
        status = 404;
      }
      response.writeHead(status, { "content-type": "application/json" });
      response.end(text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const issuer: MarquekeyIssuer = {
    publicKey: encodePublicKey("live", root.publicKey),
    url,
    issuerSub,
    revocation: null,
    async sign(jkt, overrides = {}) {
      const at = seconds();
      const claims: LicenseClaims = {
        iss: issuerSub,
        aud: MARQUEKEY_PRODUCT,
        sub: "lic_01JB7R1N8C",
        jti: `doc_${at}_${Math.random().toString(36).slice(2, 10)}`,
        mod: "live",
        cnf: { jkt },
        iat: at,
        nbf: at - 300,
        exp: at + 30 * DAY,
        grace: 14 * DAY,
        plan: "plan_01JB7P9Z3D",
        cus: "cus_01JB7R0F1Q",
        features: ["auth.sso", "resellers.issuers"],
        limits: { resellers: 2 },
        term: { kind: "subscription", interval: "P1Y" },
        src: url,
        ...overrides,
      };
      return formatBundle({
        leafTyp: "license+jwt",
        certificate,
        leaf: await signLicense(claims, issuerKey.privateKey),
      });
    },
    async answer(request, channel = "file", overrides = {}) {
      const verified = await verifyActivationRequest(request, {
        product: MARQUEKEY_PRODUCT,
        mode: "live",
        channel,
        now: seconds(),
      });
      return issuer.sign(verified.jkt, channel === "file" ? { req: verified.fingerprint, ...overrides } : overrides);
    },
    async revokeIssuer() {
      issuer.revocation = await signRevocation(
        {
          iss: rootKid,
          aud: MARQUEKEY_PRODUCT,
          mod: "live",
          iat: seconds(),
          seq: seconds(),
          revoked: [{ kid: issuerSub, at: seconds() }],
        },
        root.privateKey,
      );
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
  return issuer;
}
