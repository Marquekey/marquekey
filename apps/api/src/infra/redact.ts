const MIN_SECRET_LENGTH = 4;
const MESSAGE_LIMIT = 1024;

export function redactValues(message: string, values: readonly string[]): string {
  return values
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length)
    .reduce((text, value) => text.replaceAll(value, "[redacted]"), message)
    .slice(0, MESSAGE_LIMIT);
}
