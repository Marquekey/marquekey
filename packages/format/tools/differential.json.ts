import type { Random } from "./differential.random.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const VALUES = [
  "null",
  "true",
  "false",
  "0",
  "1",
  "-1",
  '""',
  '"x"',
  "[]",
  "{}",
  "[1]",
  '["a"]',
  '{"a":1}',
  "[null]",
  '"mk_pub_live_x"',
  '"EdDSA"',
  '"mldsa65-ed25519"',
  '"license+jwt"',
];

const MEMBER_NAMES = [
  "zz",
  "alg",
  "typ",
  "kid",
  "crit",
  "b64",
  "jwk",
  "x5c",
  "jku",
  "cty",
  "zip",
  "nbf",
  "exp",
  "meta",
];

const NUMBER_LEXEMES = [
  "0",
  "-0",
  "1.0",
  "0.0",
  "1e2",
  "1E2",
  "1e+2",
  "01",
  "-1",
  "1.5",
  "9007199254740991",
  "9007199254740992",
  "9007199254740993",
  "1e400",
  "123456789012345678901234567890",
  "0e0",
  "4294967296",
  "18446744073709551616",
];

const NUMBER_DELTAS = [1, -1, 2, -2, 299, 300, 301, -299, -300, -301, 600, 601, 3600, 3601, 86_400, 604_800, 604_801];

const ESCAPES = [
  "\\u0061",
  "\\ud800",
  "\\udc00",
  "\\ud83d\\ude00",
  "\\u2028",
  "\\u0000",
  "\\/",
  '\\"',
  "\\t",
  "\\uD800\\u0041",
  "\\ud800\\ud800",
  "\\uFFFF",
  "\\uFEFF",
  "\u00e9",
  "e\u0301",
  "\u2028",
  "\ufeff",
  "\u007f",
  "\u{1f600}",
  " ",
  "~",
  ".",
];

const INVALID_UTF8 = [[0xc3], [0xff], [0xed, 0xa0, 0x80], [0xc0, 0xaf], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82], [0x00]];

const WHITESPACE = [" ", "\t", "\n", "\r", "\f", "\u00a0", "\ufeff", "\v"];

const STRING_LENGTHS = [
  0, 1, 21, 22, 23, 39, 40, 41, 42, 43, 44, 63, 64, 65, 85, 86, 87, 127, 128, 129, 252, 253, 254, 255, 1023, 1024, 1025,
  4095, 4096, 4097,
];
const ARRAY_COUNTS = [0, 1, 7, 8, 9, 31, 32, 33, 63, 64, 65, 255, 256, 257, 499, 500, 501];
const OBJECT_COUNTS = [0, 1, 7, 8, 9, 31, 32, 33, 63, 64, 65];
const META_BYTES = [4095, 4096, 4097];
const FILL = ["a", "\u00e9", "0", "-", " ", "\u{1f600}", "A"];

interface Span {
  start: number;
  end: number;
}

interface Member extends Span {
  key: string;
  valueStart: number;
}

export function valueEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let index = from; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === "\\") {
        index++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{" || char === "[") {
      depth++;
    } else if (char === "}" || char === "]" || char === ",") {
      if (depth === 0) {
        return index;
      }
      if (char !== ",") {
        depth--;
      }
    }
  }
  return text.length;
}

function membersOf(text: string): Member[] {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map((match) => {
    const start = match.index;
    const valueStart = start + match[0].length;
    return { key: match[1] ?? "", start, valueStart, end: valueEnd(text, valueStart) };
  });
}

function stringsOf(text: string): Span[] {
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => ({
    start: match.index + 1,
    end: match.index + match[0].length - 1,
  }));
}

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

function removeMember(text: string, member: Member): string {
  if (text[member.end] === ",") {
    return splice(text, member.start, member.end + 1, "");
  }
  const before = text.lastIndexOf(",", member.start);
  const open = Math.max(text.lastIndexOf("{", member.start), text.lastIndexOf("[", member.start));
  return before > open ? splice(text, before, member.end, "") : splice(text, member.start, member.end, "");
}

function nested(depth: number): string {
  return "[".repeat(depth) + "]".repeat(depth);
}

function escapeFirstLetter(key: string): string {
  return key.replace(/[a-z]/, (char) => `\\u00${char.charCodeAt(0).toString(16)}`);
}

export function mutateStructure(text: string, random: Random): string {
  const members = membersOf(text);
  const member = members.length > 0 ? random.pick(members) : undefined;
  const open = text.indexOf("{");
  const choice = random.int(11);
  if (member === undefined || open === -1) {
    return random.chance(0.5) ? `${text}${random.pick(["}", " ", "x"])}` : text.slice(0, random.int(text.length + 1));
  }
  const memberText = text.slice(member.start, member.end);
  switch (choice) {
    case 0:
      return splice(text, open + 1, open + 1, `${memberText},`);
    case 1:
      return splice(
        text,
        open + 1,
        open + 1,
        `"${escapeFirstLetter(member.key)}"${text.slice(member.valueStart - 1, member.end)},`,
      );
    case 2:
      return removeMember(text, member);
    case 3:
      return splice(text, open + 1, open + 1, `"${random.pick(MEMBER_NAMES)}":${random.pick(VALUES)},`);
    case 4:
      return splice(text, member.valueStart, member.end, random.pick(VALUES));
    case 5:
      return splice(text, open + 1, open + 1, `"zz":${nested(60 + random.int(8))},`);
    case 6: {
      const points = [...text.matchAll(/[{[,:]/g)].map((match) => match.index + 1);
      const point = random.pick(points.length > 0 ? points : [0]);
      return splice(text, point, point, random.pick(WHITESPACE));
    }
    case 7:
      return random.chance(0.5)
        ? `${random.pick(WHITESPACE)}${text}`
        : `${text}${random.pick([" ", "\n", "x", "{}", "\u0000", ",", "]", "}"])}`;
    case 8: {
      const other = random.pick(members);
      if (other.start <= member.end && member.start <= other.end) {
        return text;
      }
      const [first, second] = other.start < member.start ? [other, member] : [member, other];
      return (
        text.slice(0, first.start) +
        text.slice(second.start, second.end) +
        text.slice(first.end, second.start) +
        text.slice(first.start, first.end) +
        text.slice(second.end)
      );
    }
    case 9: {
      const value = text.slice(member.valueStart, member.end);
      if (!value.startsWith("[") || value === "[]") {
        return splice(text, member.valueStart, member.end, `[${value}]`);
      }
      const inner = value.slice(1, -1);
      const first = inner.slice(0, valueEnd(inner, 0));
      return splice(text, member.valueStart, member.end, random.chance(0.5) ? `[${first},${inner}]` : "[]");
    }
    default:
      return text.slice(0, random.int(text.length));
  }
}

export function mutateNumbers(text: string, random: Random): string {
  const numbers = [...text.matchAll(/(?<=[:[,]\s*)-?\d[\d.eE+-]*/g)];
  if (numbers.length === 0) {
    const open = text.indexOf("{");
    return open === -1 ? text : splice(text, open + 1, open + 1, `"iat":${random.pick(NUMBER_LEXEMES)},`);
  }
  const target = random.pick(numbers);
  const start = target.index;
  const end = start + target[0].length;
  const value = Number(target[0]);
  const choice = random.int(6);
  if (choice === 0 || !Number.isSafeInteger(value)) {
    return splice(text, start, end, random.pick(NUMBER_LEXEMES));
  }
  if (choice === 1) {
    return splice(text, start, end, String(Number(random.pick(numbers)[0])));
  }
  if (choice === 2) {
    return splice(
      text,
      start,
      end,
      random.pick([`${target[0]}.0`, `${target[0]}e0`, `+${target[0]}`, `"${target[0]}"`]),
    );
  }
  return splice(text, start, end, String(Math.max(-1, value + random.pick(NUMBER_DELTAS))));
}

export function mutateUnicode(bytes: Buffer, random: Random): Buffer {
  const text = bytes.toString("utf8");
  const strings = stringsOf(text);
  if (strings.length === 0) {
    return Buffer.concat([bytes, Buffer.from([0xc3])]);
  }
  const target = random.pick(strings);
  const position = target.start + random.int(target.end - target.start + 1);
  const choice = random.int(4);
  if (choice === 0) {
    const prefix = Buffer.from(text.slice(0, position));
    return Buffer.concat([prefix, Buffer.from(random.pick(INVALID_UTF8)), Buffer.from(text.slice(position))]);
  }
  if (choice === 1) {
    const inner = text.slice(target.start, target.end);
    return Buffer.from(splice(text, target.start, target.end, escapeFirstLetter(inner)));
  }
  if (choice === 2) {
    const inner = text.slice(target.start, target.end);
    const swapped = random.chance(0.5) ? inner.toUpperCase() : inner.toLowerCase();
    return Buffer.from(splice(text, target.start, target.end, swapped === inner ? `${inner}\u0130` : swapped));
  }
  return Buffer.from(splice(text, position, position, random.pick(ESCAPES)));
}

type Path = (string | number)[];

function leaves(value: Json, path: Path, out: { path: Path; value: Json }[]): void {
  out.push({ path, value });
  if (Array.isArray(value)) {
    value.forEach((child, index) => {
      leaves(child, [...path, index], out);
    });
  } else if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, [...path, key], out);
    }
  }
}

function setAt(root: Json, path: Path, value: Json): Json {
  if (path.length === 0) {
    return value;
  }
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === "number") {
    const copy = [...root];
    copy[head] = setAt(root[head] ?? null, rest, value);
    return copy;
  }
  if (typeof root === "object" && root !== null && !Array.isArray(root) && typeof head === "string") {
    return { ...root, [head]: setAt(root[head] ?? null, rest, value) };
  }
  return root;
}

function variant(item: Json, index: number): Json {
  if (typeof item === "string") {
    return `${item}${index}`;
  }
  if (typeof item === "number") {
    return item + index;
  }
  if (typeof item === "object" && item !== null && !Array.isArray(item)) {
    const entries = Object.entries(item);
    return Object.fromEntries(entries.map(([key, child], at) => [key, at === 0 ? variant(child, index) : child]));
  }
  return item;
}

function resizedString(value: string, random: Random): string {
  const length = random.pick(STRING_LENGTHS);
  const fill = random.chance(0.4) && value.length > 0 ? value : random.pick(FILL);
  return [...fill.repeat(Math.ceil((length + 1) / Math.max(1, [...fill].length)))].slice(0, length).join("");
}

function resizedArray(value: Json[], random: Random): Json[] {
  const count = random.pick(ARRAY_COUNTS);
  const template = value[0] ?? "a";
  return Array.from({ length: count }, (_, index) =>
    index < value.length ? (value[index] as Json) : variant(template, index),
  );
}

function resizedObject(value: { [key: string]: Json }, random: Random): { [key: string]: Json } {
  const count = random.pick(OBJECT_COUNTS);
  const entries = Object.entries(value);
  const [firstKey, firstValue] = entries[0] ?? ["k", 1];
  const grown = Array.from({ length: count }, (_, index) =>
    index < entries.length
      ? (entries[index] as [string, Json])
      : ([`${firstKey}${index}`, firstValue] as [string, Json]),
  );
  return Object.fromEntries(grown);
}

function metaOf(random: Random): Json {
  if (random.chance(0.5)) {
    return { p: "x".repeat(random.pick(META_BYTES) - '{"p":""}'.length) };
  }
  return random.pick<Json>([
    { a: { b: 1 } },
    { a: { b: { c: 1 } } },
    { a: [1] },
    { a: [[1]] },
    [],
    "x",
    { a: { b: [] } },
  ]);
}

export function mutateLimits(text: string, random: Random): string {
  let root: Json;
  try {
    root = JSON.parse(text) as Json;
  } catch {
    return text;
  }
  if (typeof root !== "object" || root === null || Array.isArray(root)) {
    return text;
  }
  if (random.chance(0.15)) {
    return JSON.stringify({ ...root, meta: metaOf(random) });
  }
  const all: { path: Path; value: Json }[] = [];
  leaves(root, [], all);
  const target = random.pick(all.slice(1));
  const { value } = target;
  let next: Json = value;
  if (typeof value === "string") {
    next = resizedString(value, random);
  } else if (Array.isArray(value)) {
    next = resizedArray(value, random);
  } else if (typeof value === "object" && value !== null) {
    next = resizedObject(value, random);
  } else if (typeof value === "number") {
    next = random.pick([0, 2 ** 53 - 1, 2 ** 53, value + 1, value - 1]);
  }
  return JSON.stringify(setAt(root, target.path, next));
}
