import { createStoreClient, hasCode, hasStatus } from "@marquekey/ui/store-client.ts";
import { apiPath, isTestPath } from "./mode.ts";

export { hasCode, hasStatus };

export const { api, apiText } = createStoreClient({
  apiPath: (path) => apiPath(path),
  isTest: () => isTestPath(window.location.pathname),
  surface: "portal",
});
