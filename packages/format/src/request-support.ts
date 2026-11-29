import { readNonce } from "./claims.ts";
import { encodeBase64url } from "./encoding.ts";
import { NONCE_BYTES } from "./grammar.ts";

export const REQUEST_ERRORS = ["expired_request", "replayed_request", "epoch_conflict", "clock_skew"] as const;
export type RequestErrorCode = (typeof REQUEST_ERRORS)[number];

export class RequestError extends Error {
  readonly code: RequestErrorCode;
  readonly timestamp?: number;

  constructor(code: RequestErrorCode, timestamp?: number) {
    super(code);
    this.name = "RequestError";
    this.code = code;
    if (timestamp !== undefined) {
      this.timestamp = timestamp;
    }
  }
}

export function nonceOf(nonce: string | undefined): string {
  return readNonce(nonce ?? encodeBase64url(crypto.getRandomValues(new Uint8Array(NONCE_BYTES))));
}
