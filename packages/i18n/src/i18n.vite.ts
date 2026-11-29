import { transform } from "@lingui/native-tools";
import type { Plugin } from "vite";

const SOURCE_FILE = /\.[jt]sx?$/;

export function linguiMacros(): Plugin {
  return {
    name: "lingui-macros",
    enforce: "pre",
    async transform(code, id) {
      if (!SOURCE_FILE.test(id) || id.includes("/node_modules/") || !code.includes("/macro")) {
        return null;
      }
      const result = await transform(code, id, { macro: { descriptorFields: "id-only" }, sourceMaps: false });
      return { code: result.code, map: null };
    },
  };
}
