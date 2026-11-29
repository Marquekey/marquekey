import { rootCertificates, rootClients, rootKeys } from "@marquekey/db/root";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { type CertificateClaims, parseCompactJws } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { ID_PREFIXES as RESELLER_PREFIXES } from "@marquekey/platform/resellers/resellers.ids";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type CertificatePolicy,
  issuerPolicy,
  keyThumbprintOf,
  RESELLER_CAPABILITIES,
  RootSigningError,
  readIssuerRequest,
  resellerCertificatePolicy,
  type SignedCertificate,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, desc, eq, sql } from "drizzle-orm";
import { activeClient } from "../enterprise/clients/clients.service.ts";
import type { Deps, SessionUser } from "../infra/context.ts";
import type { Tx } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { lockedRootKey, revokedKids } from "../root-keys/root-keys.service.ts";
import { recordSignature } from "../signatures/signatures.service.ts";

interface CertificateCeiling {
  features: string[];
  limits: Record<string, number>;
  mac: number;
}

export interface SignCertificateInput {
  rootKid: string;
  clientId: string | null;
  request: string;
  name?: string | undefined;
  days: number;
  graceDays: number;
  maxDocumentDays: number;
  ceiling?: CertificateCeiling | undefined;
}

const RESELLER_ISSUER_PREFIX = RESELLER_PREFIXES.resellerIssuer.prefix;
const RESELLER_ONLY = "report.sign";

function certificateNotFound() {
  return new AppError("not_found", defineMessage("certificate not found"));
}

function subTaken(kid: string) {
  return new AppError("issuer_sub_taken", defineMessage("the issuer id {kid} belongs to another key or client"), {
    kid,
  });
}

function policyOf(input: SignCertificateInput): CertificatePolicy {
  if (input.ceiling === undefined) {
    return issuerPolicy(input.maxDocumentDays);
  }
  return resellerCertificatePolicy({
    features: input.ceiling.features,
    limits: input.ceiling.limits,
    mac: input.ceiling.mac,
    mdl: input.maxDocumentDays * SECONDS.day,
  });
}

async function assertSameClient(tx: Tx, sub: string, clientId: string | null) {
  const [other] = await tx
    .select({ id: rootCertificates.id })
    .from(rootCertificates)
    .where(and(eq(rootCertificates.issuerKid, sub), sql`${rootCertificates.clientId} is distinct from ${clientId}`))
    .limit(1);
  if (other) {
    throw subTaken(sub);
  }
}

type IssuerRequest = Awaited<ReturnType<typeof readIssuerRequest>>;

function assertRequestOf(request: IssuerRequest, clientId: string | null) {
  const isFromReseller = request.sub?.startsWith(RESELLER_ISSUER_PREFIX) || request.want.cap.includes(RESELLER_ONLY);
  if (clientId === null && isFromReseller) {
    throw new AppError("invalid_client", defineMessage("this request is from a reseller: choose its client"));
  }
  if (clientId !== null && !RESELLER_CAPABILITIES.every((capability) => request.want.cap.includes(capability))) {
    throw new AppError(
      "invalid_issuer_request",
      defineMessage("the request of a reseller must ask for license.issue and report.sign"),
    );
  }
}

const claimsOf = (token: string) => parseCompactJws(token, ISSUER_TYP).payload as unknown as CertificateClaims;

function viewOf(row: typeof rootCertificates.$inferSelect, root: { productId: string; mode: "test" | "live" }) {
  const claims = claimsOf(row.token);
  return {
    id: row.id,
    rootKid: row.rootKid,
    productId: root.productId,
    mode: root.mode,
    clientId: row.clientId,
    sub: row.issuerKid,
    name: claims.name ?? null,
    cap: claims.cap,
    features: claims.features,
    limits: claims.limits,
    mac: claims.mac,
    maxDocumentDays: claims.mdl / SECONDS.day,
    nbf: row.nbf.toISOString(),
    exp: row.exp.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function signCertificate(deps: Deps, user: SessionUser, input: SignCertificateInput) {
  if ((input.clientId === null) !== (input.ceiling === undefined)) {
    throw new AppError("invalid_request", defineMessage("a client needs a ceiling, and only a client has one"));
  }
  return deps.db.transaction(async (tx) => {
    const { row, signer } = await lockedRootKey(tx, input.rootKid);
    const client = input.clientId === null ? null : await activeClient(tx, input.clientId);
    const now = deps.now();
    const revoked = new Set(await revokedKids(row));
    const name = input.name ?? client?.name;
    const token = input.request.trim();
    let signed: SignedCertificate;
    try {
      const request = await readIssuerRequest(token, {
        product: row.productId,
        mode: row.mode,
        now: numericDate(now),
      });
      assertRequestOf(request, input.clientId);
      signed = await signIssuerCertificate(signer, {
        product: row.productId,
        request: token,
        policy: policyOf(input),
        now: numericDate(now),
        lifetimeSeconds: input.days * SECONDS.day,
        graceSeconds: input.graceDays * SECONDS.day,
        certified: new Map(row.subs.map((sub) => [sub, row.subKeys[sub] ?? null])),
        revoked,
        newSub: () => newId(client ? "rsli_" : "iss_", now),
        forceSub: client !== null,
        ...(name === undefined ? {} : { name }),
      });
    } catch (error) {
      if (error instanceof RootSigningError && error.code === "issuer_sub_taken") {
        throw new AppError("issuer_sub_taken", defineMessage("this issuer id is already certified with another key"));
      }
      if (error instanceof RootSigningError) {
        throw new AppError(
          "invalid_issuer_request",
          defineMessage(
            "the issuer request is not signed by its key for the product and mode of this root, or expired",
          ),
        );
      }
      throw error;
    }
    const { sub } = signed.claims;
    await assertSameClient(tx, sub, input.clientId);
    await tx
      .update(rootKeys)
      .set({
        subs: [...new Set([...row.subs, sub])].sort(),
        subKeys: { ...row.subKeys, [sub]: await keyThumbprintOf(signed.claims.cnf.jwk.pub) },
      })
      .where(eq(rootKeys.kid, row.kid));
    await recordSignature(tx, {
      rootKid: row.kid,
      typ: "issuer+jwt",
      subject: sub,
      token: signed.token,
      at: now,
      userId: user.id,
    });
    const id = newId("rcrt_", now);
    await tx.insert(rootCertificates).values({
      id,
      rootKid: row.kid,
      clientId: input.clientId,
      issuerKid: sub,
      token: signed.token,
      nbf: fromNumericDate(signed.claims.nbf),
      exp: fromNumericDate(signed.claims.exp),
      createdAt: now,
    });
    return {
      id,
      clientId: input.clientId,
      certificate: signed.token,
      sub,
      productId: row.productId,
      mode: row.mode,
      nbf: fromNumericDate(signed.claims.nbf).toISOString(),
      exp: fromNumericDate(signed.claims.exp).toISOString(),
    };
  });
}

export async function listCertificates(deps: Deps, query: { limit: number }) {
  const rows = await deps.db
    .select({ certificate: rootCertificates, root: { productId: rootKeys.productId, mode: rootKeys.mode } })
    .from(rootCertificates)
    .innerJoin(rootKeys, eq(rootKeys.kid, rootCertificates.rootKid))
    .orderBy(desc(rootCertificates.createdAt), desc(rootCertificates.id))
    .limit(query.limit);
  return rows.map(({ certificate, root }) => viewOf(certificate, root));
}

async function certificateWithRoot(db: Deps["db"] | Tx, id: string) {
  const [row] = await db
    .select({ certificate: rootCertificates, root: { productId: rootKeys.productId, mode: rootKeys.mode } })
    .from(rootCertificates)
    .innerJoin(rootKeys, eq(rootKeys.kid, rootCertificates.rootKid))
    .where(eq(rootCertificates.id, id));
  if (!row) {
    throw certificateNotFound();
  }
  return row;
}

export async function setCertificateClient(deps: Deps, id: string, clientId: string) {
  return deps.db.transaction(async (tx) => {
    const { certificate, root } = await certificateWithRoot(tx, id);
    if (certificate.clientId === null || !claimsOf(certificate.token).cap.includes(RESELLER_ONLY)) {
      throw new AppError(
        "invalid_client",
        defineMessage("only the certificate of a reseller can move to another client"),
      );
    }
    await activeClient(tx, clientId);
    await tx.update(rootCertificates).set({ clientId }).where(eq(rootCertificates.issuerKid, certificate.issuerKid));
    return viewOf({ ...certificate, clientId }, root);
  });
}

export async function certificateFile(deps: Deps, id: string) {
  const { certificate, root } = await certificateWithRoot(deps.db, id);
  const [client] = certificate.clientId
    ? await deps.db.select({ slug: rootClients.slug }).from(rootClients).where(eq(rootClients.id, certificate.clientId))
    : [];
  return {
    name: `${client?.slug ?? "issuer"}-${root.mode}-${certificate.issuerKid}.jwt`,
    token: certificate.token,
  };
}
