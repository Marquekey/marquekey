import type { BrandAssetContentType, BrandAssetKind } from "@marquekey/db/brands";
import { DOMParser } from "@xmldom/xmldom";

export type AssetType = "svg" | "png" | "ico" | "woff2";

interface ValidAsset {
  contentType: BrandAssetContentType;
}

const BRAND_ASSET_PROBLEMS = [
  "type_not_allowed",
  "too_large",
  "bad_dimensions",
  "malformed",
  "svg_entities",
  "svg_malformed",
  "svg_processing_instruction",
  "svg_element",
  "svg_style",
  "svg_attribute",
] as const;

export type BrandAssetProblem = (typeof BRAND_ASSET_PROBLEMS)[number];

export type BrandAssetCheck =
  | ({ ok: true } & ValidAsset)
  | { ok: false; problem: BrandAssetProblem; values: Record<string, string | number> };

export interface BrandAssetLimits {
  logoKb: number;
  faviconKb: number;
  fontKb: number;
}

const MAX_DIMENSION = 4096;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const ELEMENT_NODE = 1;
const PROCESSING_INSTRUCTION_NODE = 7;
const DOCUMENT_TYPE_NODE = 10;

export const CONTENT_TYPES: Record<AssetType, BrandAssetContentType> = {
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff2: "font/woff2",
};

export const ALLOWED_TYPES: Record<BrandAssetKind, readonly AssetType[]> = {
  logo_light: ["svg", "png"],
  logo_dark: ["svg", "png"],
  favicon: ["svg", "png", "ico"],
  font_woff2: ["woff2"],
};

function maxBytesOf(kind: BrandAssetKind, limits: BrandAssetLimits): number {
  const kb = {
    logo_light: limits.logoKb,
    logo_dark: limits.logoKb,
    favicon: limits.faviconKb,
    font_woff2: limits.fontKb,
  };
  return kb[kind] * 1024;
}

const SVG_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "use",
  "symbol",
  "text",
  "tspan",
]);

const SVG_ATTRIBUTES = new Set([
  "xmlns",
  "xmlns:xlink",
  "version",
  "id",
  "class",
  "role",
  "aria-label",
  "aria-hidden",
  "focusable",
  "viewBox",
  "preserveAspectRatio",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "dx",
  "dy",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "d",
  "points",
  "pathLength",
  "transform",
  "fill",
  "fill-opacity",
  "fill-rule",
  "clip-rule",
  "clip-path",
  "clipPathUnits",
  "mask",
  "maskUnits",
  "maskContentUnits",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "color",
  "display",
  "visibility",
  "shape-rendering",
  "vector-effect",
  "paint-order",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "offset",
  "stop-color",
  "stop-opacity",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "dominant-baseline",
  "letter-spacing",
  "enable-background",
  "mask-type",
  "href",
  "xlink:href",
]);

const TEXT_ATTRIBUTES = new Set(["aria-label"]);

const KNOWN_NAMESPACES = new Map([
  ["svg", SVG_NAMESPACE],
  ["xlink", "http://www.w3.org/1999/xlink"],
  ["inkscape", "http://www.inkscape.org/namespaces/inkscape"],
  ["sodipodi", "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"],
]);

const STYLE_PROPERTIES = new Set([
  "fill",
  "fill-opacity",
  "fill-rule",
  "clip-rule",
  "clip-path",
  "mask",
  "mask-type",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "color",
  "display",
  "visibility",
  "overflow",
  "isolation",
  "mix-blend-mode",
  "enable-background",
  "shape-rendering",
  "vector-effect",
  "paint-order",
  "stop-color",
  "stop-opacity",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "font-stretch",
  "line-height",
  "text-anchor",
  "text-align",
  "dominant-baseline",
  "letter-spacing",
  "word-spacing",
]);

const STYLE_PROPERTY = /^-?[a-z][a-z-]*$/;
const STYLE_VALUE = /^[\p{L}\p{N}\s#%.,+_()'"!-]*$/u;
const LOCAL_URL = /url\(\s*#[\w.:-]+\s*\)/gi;
const DISALLOWED_STYLE_FUNCTION = /(?:^|[^a-z-])(?!(?:rgba?|hsla?)\s*\()[a-z-]*\s*\(/i;

const DISALLOWED_FUNCTION =
  /(?:^|[^a-z-])(?!(?:url|rgba?|hsla?|matrix|translate|scale|rotate|skew[xy])\s*\()[a-z-]*\s*\(/i;

function startsWith(bytes: Uint8Array, prefix: number[], at = 0): boolean {
  return prefix.every((byte, index) => bytes[at + index] === byte);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

export function rasterSizeOf(type: "png" | "ico", bytes: Uint8Array): { width: number; height: number } | null {
  if (type === "png" && bytes.length >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (type === "ico" && bytes.length >= 8) {
    return { width: bytes[6] || 256, height: bytes[7] || 256 };
  }
  return null;
}

const PNG_SIGNATURE_BYTES = 8;
const PNG_CHUNK_OVERHEAD = 12;
const PNG_HEADER_LENGTH = 13;
const ICO_HEADER_BYTES = 6;
const ICO_ENTRY_BYTES = 16;
const WOFF2_HEADER_BYTES = 48;

function isCompletePng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = PNG_SIGNATURE_BYTES;
  let isFirst = true;
  let hasImageData = false;
  while (at + PNG_CHUNK_OVERHEAD <= bytes.length) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4, 4);
    const end = at + PNG_CHUNK_OVERHEAD + length;
    if (end > bytes.length || (isFirst && (type !== "IHDR" || length !== PNG_HEADER_LENGTH))) {
      return false;
    }
    if (type === "IEND") {
      return !isFirst && length === 0 && hasImageData && end === bytes.length;
    }
    hasImageData ||= type === "IDAT";
    isFirst = false;
    at = end;
  }
  return false;
}

function isCompleteIco(bytes: Uint8Array): boolean {
  if (bytes.length < ICO_HEADER_BYTES) {
    return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  const imagesStart = ICO_HEADER_BYTES + count * ICO_ENTRY_BYTES;
  if (count < 1 || imagesStart > bytes.length) {
    return false;
  }
  for (let index = 0; index < count; index++) {
    const entry = ICO_HEADER_BYTES + index * ICO_ENTRY_BYTES;
    const size = view.getUint32(entry + 8, true);
    const offset = view.getUint32(entry + 12, true);
    if (size < 1 || offset < imagesStart || offset + size > bytes.length) {
      return false;
    }
  }
  return true;
}

function isCompleteWoff2(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return bytes.length >= WOFF2_HEADER_BYTES && view.getUint32(8) === bytes.length;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one linear check per asset type, read top to bottom
export function checkBrandAsset(kind: BrandAssetKind, bytes: Uint8Array, limits: BrandAssetLimits): BrandAssetCheck {
  const head = new TextDecoder()
    .decode(bytes.subarray(0, 1024))
    .replace(/^\uFEFF/, "")
    .trimStart();
  const signatures: [AssetType, boolean][] = [
    ["png", startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["ico", startsWith(bytes, [0x00, 0x00, 0x01, 0x00])],
    ["woff2", ascii(bytes, 0, 4) === "wOF2"],
    ["svg", head.startsWith("<svg") || head.startsWith("<?xml") || head.startsWith("<!--")],
  ];
  const type = signatures.find(([, matches]) => matches)?.[0];
  if (!type || !ALLOWED_TYPES[kind].includes(type)) {
    return { ok: false, problem: "type_not_allowed", values: { kind, types: ALLOWED_TYPES[kind].join(", ") } };
  }
  const maxBytes = maxBytesOf(kind, limits);
  if (bytes.length > maxBytes) {
    return { ok: false, problem: "too_large", values: { kind, size: maxBytes / 1024 } };
  }
  if (type === "woff2") {
    return isCompleteWoff2(bytes)
      ? { ok: true, contentType: CONTENT_TYPES.woff2 }
      : { ok: false, problem: "malformed", values: { kind } };
  }
  if (type === "png" || type === "ico") {
    if (!(type === "png" ? isCompletePng(bytes) : isCompleteIco(bytes))) {
      return { ok: false, problem: "malformed", values: { kind } };
    }
    const size = rasterSizeOf(type, bytes);
    if (!size || size.width < 1 || size.height < 1 || size.width > MAX_DIMENSION || size.height > MAX_DIMENSION) {
      return { ok: false, problem: "bad_dimensions", values: { kind, maximum: MAX_DIMENSION } };
    }
    return { ok: true, contentType: CONTENT_TYPES[type] };
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
    return { ok: false, problem: "svg_entities", values: {} };
  }
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  const document = new DOMParser({
    errorHandler: { warning: fail, error: fail, fatalError: fail },
  }).parseFromString(text, "image/svg+xml");
  const root = document.documentElement;
  if (errors.length > 0 || !root || root.localName !== "svg" || root.namespaceURI !== SVG_NAMESPACE) {
    return { ok: false, problem: "svg_malformed", values: {} };
  }
  const pending: Node[] = Array.from(document.childNodes).filter(
    (node, index) => !(index === 0 && node.nodeType === PROCESSING_INSTRUCTION_NODE && node.nodeName === "xml"),
  );
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.nodeType === PROCESSING_INSTRUCTION_NODE || node.nodeType === DOCUMENT_TYPE_NODE) {
      return {
        ok: false,
        problem: "svg_processing_instruction",
        values: {},
      };
    }
    if (node.nodeType !== ELEMENT_NODE) {
      continue;
    }
    const element = node as Element;
    if (element.namespaceURI !== SVG_NAMESPACE || !SVG_ELEMENTS.has(element.localName ?? "")) {
      return {
        ok: false,
        problem: "svg_element",
        values: { element: element.nodeName },
      };
    }
    const style = element.getAttribute("style") ?? "";
    const isSafeStyle = style.split(";").every((declaration) => {
      const separator = declaration.indexOf(":");
      const property = declaration.slice(0, separator).trim().toLowerCase();
      const propertyValue = declaration
        .slice(separator + 1)
        .replace(LOCAL_URL, "")
        .trim();
      return (
        declaration.trim() === "" ||
        (separator > 0 &&
          STYLE_PROPERTY.test(property) &&
          (STYLE_PROPERTIES.has(property) || property.startsWith("-inkscape-")) &&
          STYLE_VALUE.test(propertyValue) &&
          (property === "font-family" || property.startsWith("-inkscape-") || !/['"]/.test(propertyValue)) &&
          !DISALLOWED_STYLE_FUNCTION.test(propertyValue))
      );
    });
    if (!isSafeStyle) {
      return {
        ok: false,
        problem: "svg_style",
        values: { element: element.nodeName },
      };
    }
    const unsafe = Array.from(element.attributes).find(({ name, value }) => {
      if (name === "style" || /^data-[a-z0-9_.-]+$/i.test(name)) {
        return false;
      }
      if (name === "xml:space") {
        return value !== "default" && value !== "preserve";
      }
      if (name.startsWith("xmlns:")) {
        return KNOWN_NAMESPACES.get(name.slice("xmlns:".length)) !== value;
      }
      const isLink = name === "href" || name === "xlink:href";
      return (
        !SVG_ATTRIBUTES.has(name) ||
        (isLink && !value.startsWith("#")) ||
        (!TEXT_ATTRIBUTES.has(name) && value.includes("\\")) ||
        (!TEXT_ATTRIBUTES.has(name) && DISALLOWED_FUNCTION.test(value)) ||
        /url\(\s*['"]?(?!#)/i.test(value)
      );
    });
    if (unsafe) {
      return {
        ok: false,
        problem: "svg_attribute",
        values: { attribute: unsafe.name, element: element.nodeName },
      };
    }
    pending.push(...Array.from(element.childNodes));
  }
  return { ok: true, contentType: CONTENT_TYPES.svg };
}
