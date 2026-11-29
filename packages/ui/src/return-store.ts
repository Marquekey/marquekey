const JKT = /^[A-Za-z0-9_-]{43}$/;

export function isSameOriginPath(path: string | null | undefined): path is string {
  if (!path?.startsWith("/") || path.startsWith("//")) {
    return false;
  }
  const hasUnsafeCharacter = [...path].some((character) => {
    const code = character.charCodeAt(0);
    return character === "\\" || code <= 0x20 || code === 0x7f;
  });
  if (hasUnsafeCharacter) {
    return false;
  }
  try {
    const { origin } = window.location;
    return new URL(path, origin).origin === origin;
  } catch {
    return false;
  }
}

export function createReturnStore(key: string) {
  function remember(path: string) {
    try {
      sessionStorage.setItem(key, path);
    } catch {}
  }

  function take(): string | null {
    try {
      const path = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      return isSameOriginPath(path) ? path : null;
    } catch {
      return null;
    }
  }

  function isPending(): boolean {
    try {
      return isSameOriginPath(sessionStorage.getItem(key));
    } catch {
      return false;
    }
  }

  return { remember, take, isPending };
}

export function parseInstance(value: string | null | undefined): string | null {
  return value && JKT.test(value) ? value : null;
}
