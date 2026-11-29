import { utf8Length } from "./json.ts";

const SOURCE_URL =
  /^(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::([1-9][0-9]{0,4}))?(?:\/[A-Za-z0-9._~-]+)*$/;
const SOURCE_URL_MAX_BYTES = 2_048;
const MAX_PORT = 65_535;

export function isSourceUrl(text: string): boolean {
  if (utf8Length(text) > SOURCE_URL_MAX_BYTES) {
    return false;
  }
  const match = SOURCE_URL.exec(text);
  if (!match) {
    return false;
  }
  return match[1] === undefined || Number(match[1]) <= MAX_PORT;
}
