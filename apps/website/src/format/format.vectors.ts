import errorsLeafSignature from "../../../../packages/format/vectors/v1/errors/leaf-signature-altered.json";
import errorsUnknownRoot from "../../../../packages/format/vectors/v1/errors/unknown-root.json";
import errorsWrongAudience from "../../../../packages/format/vectors/v1/errors/wrong-audience.json";
import expiredOutsideGrace from "../../../../packages/format/vectors/v1/expired/document-outside-grace.json";
import expiredIssuerRevoked from "../../../../packages/format/vectors/v1/expired/issuer-revoked.json";
import graceInGrace from "../../../../packages/format/vectors/v1/grace/document-in-grace.json";
import validBasic from "../../../../packages/format/vectors/v1/valid/basic.json";

export type PlaygroundExpected = { result: string; reason?: string; code?: string };

export type PlaygroundVector = {
  id: string;
  kind: string;
  input: {
    bundle: string;
    product: string;
    roots: string[];
    instance?: string;
    now: number;
    state: {
      maxIat: number;
      maxSeenNow?: number;
      revocations: Record<string, { seq: number; token: string }>;
      maxIatBySub: Record<string, number>;
      maxPubByChannelName?: Record<string, number>;
      recentReqs?: string[];
    };
    revokedIssuers: string[];
  };
  expected: PlaygroundExpected;
};

export const playgroundChoices = [
  { key: "valid", vector: validBasic as PlaygroundVector },
  { key: "grace", vector: graceInGrace as PlaygroundVector },
  { key: "expired", vector: expiredOutsideGrace as PlaygroundVector },
  { key: "otherRoot", vector: errorsUnknownRoot as PlaygroundVector },
  { key: "otherProduct", vector: errorsWrongAudience as PlaygroundVector },
  { key: "issuerRevoked", vector: expiredIssuerRevoked as PlaygroundVector },
  { key: "alteredSignature", vector: errorsLeafSignature as PlaygroundVector },
] as const;

export type PlaygroundKey = (typeof playgroundChoices)[number]["key"];
