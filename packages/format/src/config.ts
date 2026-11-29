import { fail } from "./claims.ts";
import { BASE64URL_32_BYTES, type DocumentMode, isId } from "./grammar.ts";
import { decodePublicKey, thumbprint } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";

export interface VerifierConfig {
  product: string;
  roots: readonly string[];
  devRoot?: string;
  instance?: string;
}

interface TrustedRoot {
  kid: string;
  mode: DocumentMode;
  publicKey: Uint8Array;
}

export interface ResolvedVerifierConfig {
  product: string;
  mode: Exclude<DocumentMode, "dev">;
  roots: TrustedRoot[];
  instance?: string;
}

async function trustedRootOf(text: unknown): Promise<TrustedRoot> {
  const { mode, publicKey } = decodePublicKey(typeof text === "string" ? text : fail("invalid_config"));
  return { kid: await thumbprint(publicKey), mode, publicKey };
}

export async function resolveVerifierConfig(config: VerifierConfig): Promise<ResolvedVerifierConfig> {
  const isRootList =
    Array.isArray(config.roots) && config.roots.length > 0 && config.roots.length <= FORMAT_LIMITS.roots;
  if (!isId(config.product) || !isRootList) {
    fail("invalid_config");
  }
  if (
    config.instance !== undefined &&
    !(typeof config.instance === "string" && BASE64URL_32_BYTES.test(config.instance))
  ) {
    fail("invalid_config");
  }
  const roots = await Promise.all(config.roots.map(trustedRootOf));
  const mode = roots[0]?.mode;
  if (mode === undefined || mode === "dev" || roots.some((root) => root.mode !== mode)) {
    fail("invalid_config");
  }
  const devRoot = config.devRoot === undefined ? undefined : await trustedRootOf(config.devRoot);
  if (devRoot !== undefined && (devRoot.mode !== "dev" || roots.some((root) => root.kid === devRoot.kid))) {
    fail("invalid_config");
  }
  return {
    product: config.product,
    mode,
    roots: devRoot === undefined ? roots : [...roots, devRoot],
    ...(config.instance === undefined ? {} : { instance: config.instance }),
  };
}
