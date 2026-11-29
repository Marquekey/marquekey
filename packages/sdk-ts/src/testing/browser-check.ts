import { Marquekey } from "../index.ts";
import { TestSigner } from "./signer.ts";
import { checkLicenseVectors, type LicenseVector } from "./vector-check.ts";

const PRODUCT = "prod_01JB7P9K2A";

async function webCryptoHasMldsa(): Promise<boolean> {
  try {
    const importKey = crypto.subtle.importKey.bind(crypto.subtle) as (...args: unknown[]) => Promise<CryptoKey>;
    await importKey("raw-public", new Uint8Array(1952), { name: "ML-DSA-65" }, false, ["verify"]);
    return true;
  } catch {
    return false;
  }
}

async function installedLicense(): Promise<{ state: string; features: string[] }> {
  const signer = await TestSigner.create({ product: PRODUCT });
  const license = await Marquekey.load({
    product: PRODUCT,
    publicKey: signer.publicKey,
    storage: Marquekey.memoryStorage(),
    autoRefresh: false,
  });
  await license.installBundle(await signer.signLicense({ instance: license.instance.id, features: ["sso"] }));
  const outcome = { state: license.state, features: [...(license.details?.features ?? [])] };
  license.close();
  return outcome;
}

async function report(): Promise<unknown> {
  try {
    const vectors = (await (await fetch("/vectors.json")).json()) as LicenseVector[];
    return {
      webCrypto: await webCryptoHasMldsa(),
      vectors: await checkLicenseVectors(vectors),
      license: await installedLicense(),
    };
  } catch (error) {
    return { error: String(error), stack: (error as Error).stack };
  }
}

await fetch("/result", { method: "POST", body: JSON.stringify(await report()) });
