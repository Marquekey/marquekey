import type { Mode } from "@marquekey/contracts/primitives";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { loadSnippet, renderSnippet, type SnippetKind, type SnippetLanguage } from "@marquekey/templates";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { productSrc } from "../product-hosts/product-hosts.service.ts";
import { activePublicKeys, publicRootOf } from "../trust/trust.roots.ts";
import { rootRequired } from "../trust/trust.service.ts";

const LICENSE_KEY_LINE = /^.*\{\{licenseKey\}\}.*\n?/gm;

async function publicKeyOf(deps: Deps, principal: Principal, productId: string, mode: Mode) {
  const root = await publicRootOf(deps.db, { vendorId: principal.vendorId, productId, mode });
  return root?.publicKey ?? null;
}

function missingSnippet(language: SnippetLanguage, kind: SnippetKind) {
  return new AppError("invalid_request", defineMessage("there is no {kind} snippet for {language}"), {
    kind,
    language,
  });
}

export async function buildSnippet(
  deps: Deps,
  principal: Principal,
  input: { productId: string; language: SnippetLanguage; kind: SnippetKind },
) {
  const mode = testOrLive(principal.mode);
  const product = await ownedProduct(deps.db, principal, input.productId);
  const test = await publicKeyOf(deps, principal, product.id, "test");
  const live = await publicKeyOf(deps, principal, product.id, "live");
  const key = await publicKeyOf(deps, principal, product.id, principal.mode);
  if (key === null) {
    throw rootRequired();
  }
  let source: string;
  try {
    source = loadSnippet(input.language, input.kind);
  } catch {
    throw missingSnippet(input.language, input.kind);
  }
  const server = await productSrc(deps, product, mode);
  const publicKeys = await activePublicKeys(deps.db, {
    vendorId: principal.vendorId,
    productId: product.id,
    mode: principal.mode,
  });
  const rendered = renderSnippet(source, input.language, { product: product.id, publicKeys, server });
  return {
    mode,
    language: input.language,
    kind: input.kind,
    code: mode === "live" ? rendered.replace(LICENSE_KEY_LINE, "") : rendered,
    server,
    publicKeys: { test, live },
  };
}
