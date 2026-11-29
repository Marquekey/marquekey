import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkLicenseVectors, type LicenseVector } from "./vector-check.ts";

const dir = process.argv[2] ?? "";
const index = JSON.parse(await readFile(join(dir, "index.json"), "utf8")) as { vectors: { file: string }[] };
const vectors: LicenseVector[] = [];
for (const entry of index.vectors) {
  vectors.push(JSON.parse(await readFile(join(dir, entry.file), "utf8")) as LicenseVector);
}
console.log(JSON.stringify(await checkLicenseVectors(vectors)));
