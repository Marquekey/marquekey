const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface Semver {
  core: [bigint, bigint, bigint];
  prerelease: string[];
}

function parseSemver(value: string): Semver | null {
  const match = SEMVER.exec(value.trim());
  if (!match) {
    return null;
  }
  return {
    core: [BigInt(match[1] ?? 0), BigInt(match[2] ?? 0), BigInt(match[3] ?? 0)],
    prerelease: match[4]?.split(".") ?? [],
  };
}

function compareIdentifiers(a: string, b: string): number {
  const isNumericA = /^\d+$/.test(a);
  const isNumericB = /^\d+$/.test(b);
  if (isNumericA && isNumericB) {
    return Math.sign(Number(BigInt(a) - BigInt(b)));
  }
  if (isNumericA !== isNumericB) {
    return isNumericA ? -1 : 1;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) {
    return Math.sign(b.length - a.length);
  }
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const order = compareIdentifiers(a[index] ?? "", b[index] ?? "");
    if (order !== 0) {
      return order;
    }
  }
  return Math.sign(a.length - b.length);
}

function compareSemver(a: Semver, b: Semver): number {
  for (const index of [0, 1, 2] as const) {
    if (a.core[index] !== b.core[index]) {
      return a.core[index] < b.core[index] ? -1 : 1;
    }
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

export function versionReaches(version: string | null, minVersion: string): boolean {
  if (version === null) {
    return false;
  }
  const min = parseSemver(minVersion);
  const current = parseSemver(version);
  return min && current ? compareSemver(current, min) >= 0 : version.trim().startsWith(minVersion.trim());
}
