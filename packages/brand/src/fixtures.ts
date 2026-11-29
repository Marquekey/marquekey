const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_MINIMUM = 57;
const WOFF2_HEADER_BYTES = 48;

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(data, 8);
  return chunk;
}

export function pngOf(width: number, height: number, size = PNG_MINIMUM): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const parts = [
    Uint8Array.from(PNG_SIGNATURE),
    pngChunk("IHDR", header),
    pngChunk("IDAT", new Uint8Array(Math.max(size - PNG_MINIMUM, 0))),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

export function icoOf(width: number, height: number, size = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(Math.max(size, 23));
  const view = new DataView(bytes.buffer);
  bytes.set([0, 0, 1, 0, 1, 0, width, height]);
  view.setUint32(14, bytes.length - 22, true);
  view.setUint32(18, 22, true);
  return bytes;
}

export function woff2Of(size = 100): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(Math.max(size, WOFF2_HEADER_BYTES));
  bytes.set(new TextEncoder().encode("wOF2"));
  new DataView(bytes.buffer).setUint32(8, bytes.length);
  return bytes;
}
