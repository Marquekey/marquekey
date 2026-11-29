import { writeFile } from "node:fs/promises";
import { cliOpenApiDocument } from "./openapi.document.ts";

const [out = "openapi.json"] = process.argv.slice(2);
await writeFile(out, `${JSON.stringify(cliOpenApiDocument(), null, 2)}\n`);
console.log(`wrote ${out}`);
