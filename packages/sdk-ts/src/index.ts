import { createMarquekey } from "./marquekey.ts";

export * from "./surface.ts";

export const Marquekey = createMarquekey({ devRootAllowed: false });
