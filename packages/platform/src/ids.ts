import { prefixedIdSchema } from "@marquekey/contracts/primitives";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;
const MAX_ULID_TIME = 2 ** 48 - 1;

export type IdPrefix = `${string}_`;

export function encodeUlid(time: number, random: Uint8Array): string {
  if (!Number.isInteger(time) || time < 0 || time > MAX_ULID_TIME) {
    throw new RangeError(`ULID time out of range: ${time}`);
  }
  if (random.length < RANDOM_LENGTH) {
    throw new RangeError(`ULID needs ${RANDOM_LENGTH} random bytes`);
  }
  let encodedTime = "";
  let rest = time;
  for (let i = 0; i < TIME_LENGTH; i++) {
    encodedTime = CROCKFORD[rest % 32] + encodedTime;
    rest = Math.floor(rest / 32);
  }
  let encodedRandom = "";
  for (const byte of random.subarray(0, RANDOM_LENGTH)) {
    encodedRandom += CROCKFORD[byte % 32];
  }
  return encodedTime + encodedRandom;
}

export function formatId<P extends IdPrefix>(prefix: P, time: number, random: Uint8Array): `${P}${string}` {
  prefixedIdSchema(prefix);
  return `${prefix}${encodeUlid(time, random)}`;
}

export function newId<P extends IdPrefix>(prefix: P, now: Date): `${P}${string}` {
  return formatId(prefix, now.getTime(), crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH)));
}
