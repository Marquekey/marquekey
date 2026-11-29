import { decodeBase45, encodeBase45 } from "./base45.ts";
import { fail } from "./claims.ts";
import { utf8 } from "./encoding.ts";
import { QR_PREFIX } from "./grammar.ts";
import { inflateRaw } from "./inflate.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import {
  type CreateActivationRequestInput,
  type CreatedRequest,
  type CreateRefreshRequestInput,
  createActivationRequest,
  createRefreshRequest,
} from "./requests.ts";

export interface CreatedQrRequest extends CreatedRequest {
  qr: string;
}

const JWS_CHARACTERS = /^[A-Za-z0-9_.-]+$/;
const QR_TEXT_MAX_LENGTH = QR_PREFIX.length + (FORMAT_LIMITS.qrCompressedBytes / 2) * 3;
const DEFLATE_RAW = "deflate-raw";
const WITHOUT_REPORT = { hostname: undefined, version: undefined, labels: undefined, usage: undefined };

type WithoutReport<Input> = Omit<Input, keyof typeof WITHOUT_REPORT>;

function streamOf(bytes: Uint8Array): ReadableStream<BufferSource> {
  return new Blob([new Uint8Array(bytes)]).stream();
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const compressed = streamOf(bytes).pipeThrough(new CompressionStream(DEFLATE_RAW));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

async function encodeRequestQr(token: string): Promise<string> {
  if (typeof token !== "string" || !JWS_CHARACTERS.test(token)) {
    fail();
  }
  const compressed = await deflateRaw(utf8(token));
  if (compressed.length > FORMAT_LIMITS.qrCompressedBytes) {
    fail("too_large");
  }
  return `${QR_PREFIX}${encodeBase45(compressed)}`;
}

export async function decodeRequestQr(text: string): Promise<string> {
  if (typeof text !== "string") {
    fail();
  }
  if (!text.startsWith(QR_PREFIX)) {
    fail("unsupported_version");
  }
  if (text.length > QR_TEXT_MAX_LENGTH) {
    fail("too_large");
  }
  const compressed = decodeBase45(text.slice(QR_PREFIX.length));
  const { bytes: inflated, consumed } = inflateRaw(compressed, FORMAT_LIMITS.qrInflateCeilingBytes);
  if (consumed !== compressed.length) {
    fail();
  }
  if (inflated.length > FORMAT_LIMITS.qrDecompressedBytes) {
    fail("too_large");
  }
  const token = new TextDecoder("utf-8", { ignoreBOM: true }).decode(inflated);
  return JWS_CHARACTERS.test(token) ? token : fail();
}

export async function createActivationQr(
  input: WithoutReport<CreateActivationRequestInput>,
): Promise<CreatedQrRequest> {
  const created = await createActivationRequest({ ...input, ...WITHOUT_REPORT });
  return { ...created, qr: await encodeRequestQr(created.token) };
}

export async function createRefreshQr(input: WithoutReport<CreateRefreshRequestInput>): Promise<CreatedQrRequest> {
  const created = await createRefreshRequest({ ...input, ...WITHOUT_REPORT });
  return { ...created, qr: await encodeRequestQr(created.token) };
}
