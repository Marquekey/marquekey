import { authRequest } from "@marquekey/ui/api-error.ts";
import { appPath } from "./base-path.ts";
import { goTo } from "./go-to.ts";

export const SOCIAL_NAMES = { github: "GitHub", google: "Google" } as const;

export async function startSocialSignIn(
  provider: keyof typeof SOCIAL_NAMES,
  next: string,
  options: { vendorName?: string } = {},
) {
  const vendorName = options.vendorName?.trim();
  const { url } = await authRequest<{ url: string }>("POST", "/sign-in/social", {
    provider,
    callbackURL: appPath(next),
    errorCallbackURL: appPath("/login"),
    ...(vendorName ? { additionalData: { vendorName } } : {}),
  });
  goTo(url);
}
