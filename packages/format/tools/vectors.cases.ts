import { artifactVectors } from "./vectors.artifact-cases.ts";
import { bundleVectors } from "./vectors.bundle-cases.ts";
import { createContext } from "./vectors.context.ts";
import type { VectorKeys } from "./vectors.keys.ts";
import type { Vector } from "./vectors.model.ts";
import { protocolVectors } from "./vectors.protocol-cases.ts";
import { revocationVectors } from "./vectors.revocation-cases.ts";
import { sizeVectors } from "./vectors.size-cases.ts";

export type { BundleInput, Vector, VectorState } from "./vectors.model.ts";

export async function buildVectors(keys: VectorKeys): Promise<Vector[]> {
  const context = await createContext(keys);
  const vectors = [
    ...(await bundleVectors(context)),
    ...(await revocationVectors(context)),
    ...(await artifactVectors(context)),
    ...(await protocolVectors(context)),
    ...(await sizeVectors(context)),
  ];
  const ids = new Set(vectors.map((vector) => vector.id));
  if (ids.size !== vectors.length) {
    throw new Error("vectors: duplicate id");
  }
  return vectors;
}
