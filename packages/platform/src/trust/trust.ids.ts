import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("01", {
  root: "root_",
  issuerKey: "iss_",
  issuerCertificate: "icrt_",
  rootSignature: "rsig_",
});
