import { crc32 } from "node:zlib";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
const ZIP_VERSION = 20;
const UTF8_NAMES = 0x0800;
const DOS_EPOCH_YEAR = 1980;

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

function dosStamp(at: Date) {
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  const date = ((at.getUTCFullYear() - DOS_EPOCH_YEAR) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  return { time, date };
}

function header(size: number, write: (view: DataView) => void) {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer));
  return bytes;
}

export function storedZip(entries: readonly ZipEntry[], at: Date): Uint8Array<ArrayBuffer> {
  const { time, date } = dosStamp(at);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const checksum = crc32(entry.bytes);
    const shared = (view: DataView, start: number) => {
      view.setUint16(start, ZIP_VERSION, true);
      view.setUint16(start + 2, UTF8_NAMES, true);
      view.setUint16(start + 4, 0, true);
      view.setUint16(start + 6, time, true);
      view.setUint16(start + 8, date, true);
      view.setUint32(start + 10, checksum, true);
      view.setUint32(start + 14, entry.bytes.length, true);
      view.setUint32(start + 18, entry.bytes.length, true);
      view.setUint16(start + 22, name.length, true);
    };
    const local = header(30, (view) => {
      view.setUint32(0, LOCAL_HEADER, true);
      shared(view, 4);
    });
    central.push(
      header(46, (view) => {
        view.setUint32(0, CENTRAL_HEADER, true);
        view.setUint16(4, ZIP_VERSION, true);
        shared(view, 6);
        view.setUint32(42, offset, true);
      }),
      name,
    );
    parts.push(local, name, entry.bytes);
    offset += local.length + name.length + entry.bytes.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const end = header(22, (view) => {
    view.setUint32(0, END_OF_CENTRAL, true);
    view.setUint16(8, entries.length, true);
    view.setUint16(10, entries.length, true);
    view.setUint32(12, centralSize, true);
    view.setUint32(16, offset, true);
  });
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}
