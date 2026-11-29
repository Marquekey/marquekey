import { createHash, createHmac } from "node:crypto";

const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

function encode(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

export interface PresignInput {
  method: "GET" | "PUT";
  endpoint: URL;
  region: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
  expiresSeconds: number;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}

export function presignS3Url(input: PresignInput): URL {
  const amzDate = input.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
  const path = `/${input.bucket}/${input.key}`.split("/").map(encode).join("/");
  const headers = Object.entries({ ...input.headers, host: input.endpoint.host })
    .map(([name, value]) => [name.toLowerCase(), value.trim()] as const)
    .sort(([a], [b]) => compareBytes(a, b));
  const signedHeaders = headers.map(([name]) => name).join(";");
  const query: Record<string, string> = {
    ...input.query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${input.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(input.expiresSeconds),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.entries(query)
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const canonicalRequest = [
    input.method,
    path,
    canonicalQuery,
    `${headers.map(([name, value]) => `${name}:${value}`).join("\n")}\n`,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const signingKey = [dateStamp, input.region, "s3", "aws4_request"].reduce<Buffer>(
    (key, part) => createHmac("sha256", key).update(part).digest(),
    Buffer.from(`AWS4${input.secretAccessKey}`),
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return new URL(`${input.endpoint.origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`);
}
