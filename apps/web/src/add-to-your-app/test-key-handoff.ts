let pending: { productId: string; licenseKey: string } | null = null;

export function rememberTestKey(productId: string, licenseKey: string): void {
  pending = { productId, licenseKey };
}

export function peekTestKey(productId: string): string | null {
  return pending?.productId === productId ? pending.licenseKey : null;
}

export function forgetTestKey(): void {
  pending = null;
}
