import { describe, expect, test } from "bun:test";
import { icoOf, pngOf, woff2Of } from "@marquekey/brand/fixtures";
import { type BrandAssetLimits, checkBrandAsset } from "./brand.assets.ts";

const encode = (text: string) => new TextEncoder().encode(text);

const LIMITS: BrandAssetLimits = { logoKb: 512, faviconKb: 64, fontKb: 256 };

const testPng = pngOf;

const VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><use href="#g"/></svg>';

describe("checkBrandAsset", () => {
  test("a valid SVG is accepted as image/svg+xml", () => {
    expect(checkBrandAsset("logo_light", encode(VALID_SVG), LIMITS)).toEqual({
      ok: true,
      contentType: "image/svg+xml",
    });
  });

  const unsafe = {
    script: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    onload: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    foreignObject: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>',
    set: '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="javascript:alert(1)"/></svg>',
    animate:
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="href" values="javascript:alert(1)"/></svg>',
    "style element": '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{fill:url(https://x.test/a)}</style></svg>',
    "style with url": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://x.test/a)"/></svg>',
    "style with import": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="@import \'x.css\'"/></svg>',
    "xml:base": '<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://x.test/"><rect/></svg>',
    "external href": '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://x.test/a.svg#x"/></svg>',
    "external xlink:href":
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="data:x"/></svg>',
    "external fill": '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://x.test/p)"/></svg>',
    DTD: '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
    "not SVG namespace": "<svg><rect/></svg>",
    malformed: '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>',
    "stylesheet instruction before the root":
      '<?xml-stylesheet href="https://x.test/x.css" type="text/css"?><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
    "processing instruction after the root":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg><?xml-stylesheet href="x"?>',
    "escaped url in a presentation attribute":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="u\\72l(https://x.test/a)"/></svg>',
    "style attribute with an escaped url":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:u\\72l(https://x.test/a)"/></svg>',
    "style attribute with an escaped import":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="@\\69mport \'x\'"/></svg>',
    "style attribute with image-set":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:image-set(\'https://e/x\' 1x)"/></svg>',
    "image-set in a presentation attribute":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="image-set(\'https://e/x\' 1x)"/></svg>',
    "a style property outside the allowlist":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background-image:url(#a)"/></svg>',
    "an external url after a local one in style":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(#a) url(https://x.test/a)"/></svg>',
    "a quoted url in style": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(\'#a\')"/></svg>',
    "an escape hidden by an entity in style":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:u&#92;72l(https://x.test/a)"/></svg>',
    "a comment in style": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:red/**/;mask:url(#a)"/></svg>',
    "a block in style":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:red}rect{fill:url(https://x.test/a)"/></svg>',
    "an escaped property in style": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="f\\69ll:red"/></svg>',
    "var in style": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:var(--x)"/></svg>',
    "a quote in a color in style": '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:\'red\'"/></svg>',
    "an import hidden by a namespace prefix in style":
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="-inkscape-x:\'a\' @import"/></svg>',
    "xmlns:svg bound to another namespace":
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="https://x.test/ns"><rect/></svg>',
    "an unknown namespace declaration":
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="https://x.test/ns"><rect/></svg>',
    "an attribute in the Inkscape namespace":
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.3"><rect/></svg>',
    "an invalid xml:space": '<svg xmlns="http://www.w3.org/2000/svg" xml:space="x"><rect/></svg>',
  };
  for (const [name, svg] of Object.entries(unsafe)) {
    test(`an SVG with ${name} is rejected`, () => {
      expect(checkBrandAsset("favicon", encode(svg), LIMITS).ok).toBe(false);
    });
  }

  const exports = {
    "Illustrator Export As with presentation attributes": `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" data-name="Layer 1" viewBox="0 0 120 40"><defs><linearGradient id="linear-gradient" x1="0" y1="20" x2="120" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1d4ed8"/><stop offset="1" stop-color="#9333ea"/></linearGradient></defs><title>acme-logo</title><g id="Layer_2" data-name="Layer 2"><path d="M0 0h40v40H0z" fill="url(#linear-gradient)"/><circle cx="80" cy="20" r="16" fill="#111827" fill-opacity="0.8"/></g></svg>`,
    "Illustrator Save As SVG": `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 28.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px"
	 viewBox="0 0 120 40" style="enable-background:new 0 0 120 40;" xml:space="preserve">
<g>
	<path fill="#1D4ED8" d="M0,0h40v40H0V0z"/>
	<polygon fill="#9333EA" points="60,0 80,40 40,40 	"/>
</g>
</svg>
`,
    "Figma with a mask": `<svg width="120" height="40" viewBox="0 0 120 40" fill="none" xmlns="http://www.w3.org/2000/svg">
<mask id="mask0_12_34" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="40" height="40">
<circle cx="20" cy="20" r="20" fill="#D9D9D9"/>
</mask>
<g mask="url(#mask0_12_34)">
<rect width="40" height="40" fill="url(#paint0_linear_12_34)"/>
</g>
<path d="M60 8H96V32H60V8Z" fill="#111827"/>
<defs>
<linearGradient id="paint0_linear_12_34" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
<stop stop-color="#1D4ED8"/>
<stop offset="1" stop-color="#9333EA" stop-opacity="0.5"/>
</linearGradient>
</defs>
</svg>
`,
    "Inkscape plain SVG": `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->

<svg
   width="120mm"
   height="40mm"
   viewBox="0 0 120 40"
   version="1.1"
   id="svg1"
   xmlns="http://www.w3.org/2000/svg"
   xmlns:svg="http://www.w3.org/2000/svg">
  <defs
     id="defs1">
    <linearGradient
       id="linearGradient1">
      <stop
         style="stop-color:#1d4ed8;stop-opacity:1;"
         offset="0"
         id="stop1" />
    </linearGradient>
  </defs>
  <g
     id="layer1">
    <rect
       style="fill:url(#linearGradient1);fill-opacity:1;stroke:#000000;stroke-width:0.264583;stroke-linecap:butt;stroke-linejoin:miter;stroke-dasharray:none;stroke-opacity:1;paint-order:markers stroke fill"
       id="rect1"
       width="40"
       height="40"
       x="0"
       y="0" />
    <text
       xml:space="preserve"
       style="font-size:10.5833px;line-height:1.25;font-family:'DejaVu Sans', sans-serif;-inkscape-font-specification:'DejaVu Sans Bold';fill:rgb(17, 24, 39);display:inline;mix-blend-mode:normal;isolation:auto"
       x="50"
       y="25"
       id="text1"><tspan
         id="tspan1"
         x="50"
         y="25">Acme</tspan></text>
  </g>
</svg>
`,
  };
  for (const [name, svg] of Object.entries(exports)) {
    test(`a logo from ${name} is accepted`, () => {
      expect(checkBrandAsset("logo_light", encode(svg), LIMITS).ok).toBe(true);
    });
  }

  test("the XML declaration, colors and transforms are accepted", () => {
    const svg =
      '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" aria-label="Acme (Cloud)"><g transform="translate(1 1) rotate(45)"><rect fill="rgb(1, 2, 3)" stroke="hsla(1, 50%, 50%, 0.5)"/></g></svg>';
    expect(checkBrandAsset("logo_dark", encode(svg), LIMITS).ok).toBe(true);
  });

  test("an SVG with a script, an event handler or an external reference is rejected with its reason", () => {
    const script = checkBrandAsset(
      "logo_light",
      encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      LIMITS,
    );
    expect(script).toMatchObject({ ok: false, problem: "svg_element" });
    const handler = checkBrandAsset(
      "logo_light",
      encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
      LIMITS,
    );
    expect(handler).toMatchObject({ ok: false, problem: "svg_attribute" });
  });

  test("the type comes from the first bytes: a PNG is a PNG whatever its name", () => {
    expect(checkBrandAsset("logo_light", testPng(200, 50), LIMITS)).toEqual({ ok: true, contentType: "image/png" });
    expect(checkBrandAsset("font_woff2", testPng(10, 10), LIMITS)).toMatchObject({
      ok: false,
      problem: "type_not_allowed",
    });
  });

  test("a PNG with more than 4096 pixels on a side is rejected", () => {
    expect(checkBrandAsset("logo_light", testPng(5000, 100), LIMITS)).toMatchObject({
      ok: false,
      problem: "bad_dimensions",
    });
  });

  test("the favicon accepts ICO and the logos do not", () => {
    const ico = icoOf(16, 16, 32);
    expect(checkBrandAsset("favicon", ico, LIMITS)).toEqual({ ok: true, contentType: "image/x-icon" });
    expect(checkBrandAsset("logo_light", ico, LIMITS)).toMatchObject({ ok: false, problem: "type_not_allowed" });
  });

  test("the size caps come from the limits of each kind", () => {
    expect(checkBrandAsset("logo_light", testPng(10, 10, 513 * 1024), LIMITS)).toMatchObject({
      ok: false,
      problem: "too_large",
      values: { size: 512 },
    });
    expect(checkBrandAsset("logo_light", testPng(10, 10, 513 * 1024), { ...LIMITS, logoKb: 600 }).ok).toBe(true);
    expect(checkBrandAsset("favicon", testPng(10, 10, 65 * 1024), LIMITS)).toMatchObject({
      ok: false,
      problem: "too_large",
      values: { size: 64 },
    });
    const font = new Uint8Array(300 * 1024);
    font.set(encode("wOF2"));
    expect(checkBrandAsset("font_woff2", font, LIMITS)).toMatchObject({
      ok: false,
      problem: "too_large",
      values: { size: 256 },
    });
    expect(checkBrandAsset("font_woff2", woff2Of(200 * 1024), LIMITS).ok).toBe(true);
  });

  test("a PNG, an ICO or a woff2 is accepted only when its structure is complete", () => {
    const png = pngOf(200, 50);
    const withoutEnd = png.subarray(0, png.length - 12);
    const trailing = new Uint8Array([...png, 0]);
    const noData = new Uint8Array([...png.subarray(0, 33), ...png.subarray(png.length - 12)]);
    const lyingLength = Uint8Array.from(png);
    new DataView(lyingLength.buffer).setUint32(8, 14);
    const encoder = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
      "base64",
    );
    expect(checkBrandAsset("logo_light", new Uint8Array(encoder), LIMITS).ok).toBe(true);
    expect(checkBrandAsset("logo_light", png, LIMITS).ok).toBe(true);
    for (const broken of [png.subarray(0, 24), png.subarray(0, 33), withoutEnd, trailing, noData, lyingLength]) {
      expect(checkBrandAsset("logo_light", broken, LIMITS)).toMatchObject({ ok: false, problem: "malformed" });
    }
    const ico = icoOf(16, 16);
    const pastTheEnd = Uint8Array.from(ico);
    new DataView(pastTheEnd.buffer).setUint32(14, ico.length);
    const noImages = Uint8Array.from(ico);
    noImages[4] = 3;
    expect(checkBrandAsset("favicon", ico, LIMITS).ok).toBe(true);
    for (const broken of [Uint8Array.from([0, 0, 1, 0, 1, 0, 16, 16]), ico.subarray(0, 20), pastTheEnd, noImages]) {
      expect(checkBrandAsset("favicon", broken, LIMITS)).toMatchObject({ ok: false, problem: "malformed" });
    }
    const font = woff2Of(100);
    const wrongLength = Uint8Array.from(font);
    new DataView(wrongLength.buffer).setUint32(8, 99);
    expect(checkBrandAsset("font_woff2", font, LIMITS).ok).toBe(true);
    for (const broken of [encode("wOF2<script>alert(1)</script>"), font.subarray(0, 40), wrongLength]) {
      expect(checkBrandAsset("font_woff2", broken, LIMITS)).toMatchObject({ ok: false, problem: "malformed" });
    }
  });
});
