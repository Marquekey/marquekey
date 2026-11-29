export function etagMatches(header: string | undefined, etag: string): boolean {
  return (header ?? "")
    .split(",")
    .map((value) => value.trim().replace(/^W\//, ""))
    .some((value) => value === etag || value === "*");
}
