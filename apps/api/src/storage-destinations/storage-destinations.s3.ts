import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { z } from "@hono/zod-openapi";
import type { OutboundHttp } from "../infra/outbound-http.ts";
import { redactValues } from "../infra/redact.ts";
import { signAwsRequest } from "./storage-destinations.sigv4.ts";

const MULTIPART_THRESHOLD_BYTES = 64 * 1024 * 1024;
const PART_BYTES = 16 * 1024 * 1024;
const LIST_MAX_BYTES = 16 * 1024 * 1024;
const ERROR_TEXT_LENGTH = 300;
const LIST_MAX_PAGES = 10;
const STREAM_TIMEOUT_MS = 6 * 60 * 60 * 1000;

export const S3Config = z
  .strictObject({
    endpoint: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .refine((value) => {
        const url = new URL(value);
        return url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
      })
      .optional(),
    region: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .default("us-east-1"),
    bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    folder: z
      .string()
      .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/)
      .max(200)
      .refine((value) => !value.split("/").some((part) => part === "." || part === ".."))
      .optional(),
  })
  .openapi("S3DestinationConfig");

export const S3Secrets = z
  .strictObject({
    accessKeyId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[\x21-\x7e]+$/),
    secretAccessKey: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[\x21-\x7e]+$/),
  })
  .openapi("S3DestinationSecrets");

export type S3ConfigValue = z.infer<typeof S3Config>;
export type S3SecretsValue = z.infer<typeof S3Secrets>;

export class ObjectStoreError extends Error {}

export interface StoredObject {
  key: string;
  sizeBytes: number;
}

export interface ObjectStore {
  put: (key: string, file: string) => Promise<void>;
  putBytes: (key: string, body: Uint8Array) => Promise<void>;
  open: (key: string) => Promise<ReadableStream<Uint8Array>>;
  read: (key: string) => Promise<Uint8Array>;
  remove: (key: string) => Promise<void>;
  abortUploads: (key: string) => Promise<void>;
  list: (prefix: string) => Promise<StoredObject[]>;
}

export interface TargetPolicy {
  allowPrivate: boolean;
  timeoutMs: number;
}

function xmlValues(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((match) =>
    (match[1] ?? "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'")
      .replaceAll("&amp;", "&"),
  );
}

function joinKey(...parts: (string | undefined)[]) {
  return parts.filter((part): part is string => Boolean(part)).join("/");
}

export function endpointOf(config: S3ConfigValue): URL {
  return new URL(config.endpoint ?? `https://s3.${config.region}.amazonaws.com`);
}

export function openS3Store(
  outbound: OutboundHttp,
  config: S3ConfigValue,
  secrets: S3SecretsValue,
  policy: TargetPolicy,
  now: () => Date,
): ObjectStore {
  const endpoint = endpointOf(config);
  const secretValues = [secrets.accessKeyId, secrets.secretAccessKey];
  const objectPath = (key: string) => `/${config.bucket}/${joinKey(config.folder, key)}`;

  const send = async (
    method: string,
    path: string,
    options: { query?: Record<string, string>; body?: Uint8Array; stream?: boolean },
  ) => {
    const body = options.body ?? new Uint8Array();
    const payloadHash = createHash("sha256").update(body).digest("hex");
    const signed = signAwsRequest({
      method,
      path,
      query: options.query ?? {},
      accessKeyId: secrets.accessKeyId,
      secretAccessKey: secrets.secretAccessKey,
      region: config.region,
      service: "s3",
      host: endpoint.host,
      headers: { "x-amz-content-sha256": payloadHash },
      body: "",
      payloadHash,
      now: now(),
    });
    const url = new URL(path.split("/").map(encodeURIComponent).join("/"), endpoint);
    url.search = Object.entries(options.query ?? {})
      .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      .join("&");
    const response = await outbound
      .fetch(url, {
        method,
        headers: signed,
        body: body.byteLength > 0 ? body : null,
        maxRedirects: 0,
        timeoutMs: options.stream ? Math.max(policy.timeoutMs, STREAM_TIMEOUT_MS) : policy.timeoutMs,
        maxBytes: LIST_MAX_BYTES,
        stream: options.stream ?? false,
        allowPrivate: policy.allowPrivate,
        allowHttp: policy.allowPrivate,
      })
      .catch((error: unknown) => {
        throw new ObjectStoreError(`no answer: ${redactValues((error as Error).message, secretValues)}`);
      });
    if (response.status >= 300) {
      const text = options.stream ? "" : redactValues(await response.text(), secretValues).slice(0, ERROR_TEXT_LENGTH);
      throw new ObjectStoreError(`answered ${response.status} to ${method}${text ? `: ${text}` : ""}`);
    }
    return response;
  };

  const putFile = async (key: string, file: string) => {
    const { size } = await stat(file);
    const handle = await open(file, "r");
    try {
      if (size < MULTIPART_THRESHOLD_BYTES) {
        const body = new Uint8Array(size);
        await handle.read(body, 0, size, 0);
        await send("PUT", objectPath(key), { body });
        return;
      }
      const created = await (await send("POST", objectPath(key), { query: { uploads: "" } })).text();
      const uploadId = xmlValues(created, "UploadId")[0];
      if (!uploadId) {
        throw new ObjectStoreError("the multipart upload did not start");
      }
      try {
        const parts: string[] = [];
        for (let offset = 0, part = 1; offset < size; offset += PART_BYTES, part++) {
          const length = Math.min(PART_BYTES, size - offset);
          const body = new Uint8Array(length);
          await handle.read(body, 0, length, offset);
          const uploaded = await send("PUT", objectPath(key), { query: { partNumber: String(part), uploadId }, body });
          parts.push(`<Part><PartNumber>${part}</PartNumber><ETag>${uploaded.headers.get("etag") ?? ""}</ETag></Part>`);
        }
        const completion = new TextEncoder().encode(
          `<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`,
        );
        await send("POST", objectPath(key), { query: { uploadId }, body: completion });
      } catch (error) {
        await send("DELETE", objectPath(key), { query: { uploadId } }).catch(() => {});
        throw error;
      }
    } finally {
      await handle.close();
    }
  };

  return {
    put: putFile,
    async putBytes(key, body) {
      await send("PUT", objectPath(key), { body });
    },
    async open(key) {
      const response = await send("GET", objectPath(key), { stream: true });
      if (!response.body) {
        throw new ObjectStoreError("answered without the object");
      }
      return response.body;
    },
    async read(key) {
      return new Uint8Array(await (await send("GET", objectPath(key), {})).arrayBuffer());
    },
    async remove(key) {
      await send("DELETE", objectPath(key), {});
    },
    async abortUploads(key) {
      const fullKey = joinKey(config.folder, key);
      const xml = await (await send("GET", `/${config.bucket}`, { query: { uploads: "", prefix: fullKey } })).text();
      const keys = xmlValues(xml, "Key");
      for (const [index, uploadId] of xmlValues(xml, "UploadId").entries()) {
        if (keys[index] === fullKey) {
          await send("DELETE", objectPath(key), { query: { uploadId } });
        }
      }
    },
    async list(prefix) {
      const folder = config.folder ?? "";
      const listed: StoredObject[] = [];
      let token: string | undefined;
      let pages = 0;
      do {
        pages += 1;
        const query: Record<string, string> = {
          "list-type": "2",
          prefix: joinKey(folder, prefix),
          ...(token ? { "continuation-token": token } : {}),
        };
        const xml = await (await send("GET", `/${config.bucket}`, { query })).text();
        const keys = xmlValues(xml, "Key");
        const sizes = xmlValues(xml, "Size");
        keys.forEach((key, index) => {
          listed.push({ key: folder ? key.slice(folder.length + 1) : key, sizeBytes: Number(sizes[index] ?? 0) });
        });
        token = xml.includes("<IsTruncated>true</IsTruncated>")
          ? xmlValues(xml, "NextContinuationToken")[0]
          : undefined;
      } while (token && pages < LIST_MAX_PAGES);
      return listed;
    },
  };
}
