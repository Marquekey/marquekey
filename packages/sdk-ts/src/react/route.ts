import { type LicenseSource, publicState, resolveLicense } from "../guard.ts";

export function licenseStateRoute(options: { license: LicenseSource }): () => Response {
  return () =>
    Response.json(publicState(resolveLicense(options.license)), { headers: { "Cache-Control": "no-store" } });
}
