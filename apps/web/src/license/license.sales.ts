const CONTACT_SALES_PATH = "/#contact-sales";
const WEB_PROTOCOLS = new Set(["https:", "http:"]);

export function salesUrlOf(upgradeUrl: string | null): string | null {
  if (!upgradeUrl || !URL.canParse(upgradeUrl)) {
    return null;
  }
  const url = new URL(upgradeUrl);
  return WEB_PROTOCOLS.has(url.protocol) ? `${url.origin}${CONTACT_SALES_PATH}` : null;
}
