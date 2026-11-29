import { verifyArtifactManifestBundle, verifyBrandBundle, verifyBundle } from "@marquekey/format/verify";

const builds = [verifyBundle, verifyArtifactManifestBundle, verifyBrandBundle].map((entry) =>
  /devRootAllowed:\s*(?:true|!0)/.test(String(entry)) ? "dev-root" : "default",
);
console.log(new Set(builds).size === 1 ? builds[0] : "mixed");
