import { verifyBrand } from "./brand.ts";
import { claimTrial, loadLicense, redeemActivationCode, trialAvailable, trialUrl } from "./license.ts";
import { fileStorage, memoryStorage } from "./storage.ts";
import type { CatalogTypes, LoadOptions, MarquekeySdk } from "./types.ts";

export function createMarquekey(build: { devRootAllowed: boolean }): MarquekeySdk {
  return {
    load: <C extends CatalogTypes = CatalogTypes>(options: LoadOptions) => loadLicense<C>(options, build),
    fileStorage,
    memoryStorage,
    trialAvailable: (options) => trialAvailable(options, build),
    trialUrl: (options, trial) => trialUrl(options, trial, build),
    claimTrial: <C extends CatalogTypes = CatalogTypes>(options: LoadOptions) => claimTrial<C>(options, build),
    redeemActivationCode: <C extends CatalogTypes = CatalogTypes>(options: LoadOptions, code: string) =>
      redeemActivationCode<C>(options, code, build),
    verifyBrand,
  };
}
