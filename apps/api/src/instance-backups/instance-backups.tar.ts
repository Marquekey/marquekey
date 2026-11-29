import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileStream } from "../infra/files.ts";

const BLOCK = 512;
const NAME = /^[a-z0-9][a-z0-9._-]{0,98}$/;
const OCTAL_SIZE_LIMIT = 8 ** 11;

export interface TarEntry {
  name: string;
  offset: number;
  sizeBytes: number;
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function sizeField(size: number): Buffer {
  if (size < OCTAL_SIZE_LIMIT) {
    return Buffer.from(octal(size, 12), "ascii");
  }
  const field = Buffer.alloc(12);
  field[0] = 0x80;
  let rest = BigInt(size);
  for (let index = 11; index > 0; index--) {
    field[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return field;
}

function readSize(field: Buffer): number {
  if ((field[0] ?? 0) & 0x80) {
    let value = 0n;
    for (let index = 1; index < 12; index++) {
      value = (value << 8n) | BigInt(field[index] ?? 0);
    }
    return Number(value);
  }
  const text = field.toString("ascii").replace(/[\0 ]+$/g, "");
  return /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : Number.NaN;
}

function header(name: string, size: number, mtime: Date): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, "ascii");
  block.write(octal(0o600, 8), 100, "ascii");
  block.write(octal(0, 8), 108, "ascii");
  block.write(octal(0, 8), 116, "ascii");
  sizeField(size).copy(block, 124);
  block.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, "ascii");
  block.write("        ", 148, "ascii");
  block.write("0", 156, "ascii");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of block) {
    sum += byte;
  }
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

function padding(size: number): Buffer {
  return Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);
}

export async function writeTar(target: string, files: { name: string; path: string }[], mtime: Date) {
  async function* blocks() {
    for (const file of files) {
      if (!NAME.test(file.name)) {
        throw new Error(`the archive cannot hold the name ${file.name}`);
      }
      const { size } = await stat(file.path);
      yield header(file.name, size, mtime);
      for await (const chunk of createReadStream(file.path)) {
        yield chunk as Buffer;
      }
      yield padding(size);
    }
    yield Buffer.alloc(BLOCK * 2);
  }
  await pipeline(Readable.from(blocks()), createWriteStream(target, { mode: 0o600 }));
}

export async function listTar(path: string): Promise<TarEntry[]> {
  const handle = await open(path, "r");
  try {
    const { size: total } = await handle.stat();
    const entries: TarEntry[] = [];
    let offset = 0;
    const block = Buffer.alloc(BLOCK);
    while (offset + BLOCK <= total) {
      await handle.read(block, 0, BLOCK, offset);
      if (block.every((byte) => byte === 0)) {
        return entries;
      }
      const name = block.subarray(0, 100).toString("ascii").replace(/\0.*$/s, "");
      const size = readSize(block.subarray(124, 136));
      const type = block.subarray(156, 157).toString("ascii");
      if (!NAME.test(name) || !Number.isSafeInteger(size) || size < 0 || (type !== "0" && type !== "\0")) {
        throw new Error("the archive is not a backup of the instance");
      }
      if (offset + BLOCK + size > total || entries.some((entry) => entry.name === name)) {
        throw new Error("the archive is not a backup of the instance");
      }
      entries.push({ name, offset: offset + BLOCK, sizeBytes: size });
      offset += BLOCK + size + padding(size).length;
    }
    throw new Error("the archive is truncated");
  } finally {
    await handle.close();
  }
}

export function entryStream(path: string, entry: TarEntry): ReadableStream<Uint8Array> {
  if (entry.sizeBytes === 0) {
    return new ReadableStream({ start: (controller) => controller.close() });
  }
  return fileStream(path, { start: entry.offset, end: entry.offset + entry.sizeBytes - 1 });
}
