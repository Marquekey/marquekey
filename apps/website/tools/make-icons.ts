import { Resvg } from "@resvg/resvg-js";
import { markSvg } from "./seo-og";

function png(size: number, background?: string): Buffer {
  return Buffer.from(new Resvg(markSvg(size, background), { fitTo: { mode: "width", value: size } }).render().asPng());
}

await Bun.write("public/apple-touch-icon.png", png(180, "#f4f6f9"));
const small = png(32);
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header.writeUInt8(32, 6);
header.writeUInt8(32, 7);
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(small.length, 14);
header.writeUInt32LE(22, 18);
await Bun.write("public/favicon.ico", Buffer.concat([header, small]));
console.log("make-icons: apple-touch-icon.png and favicon.ico written");
