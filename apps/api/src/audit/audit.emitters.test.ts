import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

const API = join(import.meta.dir, "../..");
const SRC = join(API, "src");
const RESELLER_SUBJECTS =
  /^(license|activation|lease|usage|order|subscription|payment|payment_link|customer|customer_email|contact|trial|simulator)\.|^artifact\.downloaded$/;
const PRINCIPAL_EMITTERS = new Set(["recordForPrincipal"]);
const VENDOR_EMITTERS = new Set(["recordUserEvent", "recordInstanceEvent", "recordConfigEvent"]);
const SKIPPED = /(\.test\.ts|\/testing\/|\/test\/)/;

interface Emitter {
  at: string;
  via: string;
  actions: string[];
  resellerId: "explicit" | "optional" | "missing";
}

function partsOf(type: ts.Type | undefined): ts.Type[] {
  if (!type) {
    return [];
  }
  return type.isUnion() ? type.types : [type];
}

function actionsOf(checker: ts.TypeChecker, type: ts.Type | undefined): string[] {
  return partsOf(type).map((part) => (part.isStringLiteral() ? part.value : checker.typeToString(part)));
}

function calleeOf(node: ts.Node): string | null {
  const call = node.parent;
  return call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) ? call.expression.text : null;
}

function insideVendorEmitter(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name && VENDOR_EMITTERS.has(current.name.text)) {
      return true;
    }
  }
  return false;
}

function isRecordedEvent(type: ts.Type | undefined): boolean {
  return partsOf(type).some((part) => (part.aliasSymbol ?? part.getSymbol())?.getName() === "RecordedEvent");
}

function resellerOf(type: ts.Type): Emitter["resellerId"] {
  const reseller = type.getProperty("resellerId");
  if (reseller === undefined) {
    return "missing";
  }
  return (reseller.flags & ts.SymbolFlags.Optional) === 0 ? "explicit" : "optional";
}

function emitterAt(checker: ts.TypeChecker, node: ts.Node, at: string): Emitter | null {
  if (ts.isObjectLiteralExpression(node) && isRecordedEvent(checker.getContextualType(node))) {
    const type = checker.getTypeAtLocation(node);
    const action = type.getProperty("action");
    return {
      at,
      via: calleeOf(node) ?? "callback",
      actions: actionsOf(checker, action ? checker.getTypeOfSymbolAtLocation(action, node) : undefined),
      resellerId: resellerOf(type),
    };
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && VENDOR_EMITTERS.has(node.expression.text)) {
    const action = node.arguments[2];
    return {
      at,
      via: node.expression.text,
      actions: action ? actionsOf(checker, checker.getTypeAtLocation(action)) : [],
      resellerId: "missing",
    };
  }
  return null;
}

async function emitters(): Promise<Emitter[]> {
  const entries = await readdir(SRC, { recursive: true });
  const files = entries
    .filter((file) => file.endsWith(".ts") && !SKIPPED.test(`/${file}`))
    .map((file) => join(SRC, file));
  const config = ts.readConfigFile(join(API, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, API);
  const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();
  const found: Emitter[] = [];
  for (const source of program.getSourceFiles()) {
    if (!source.fileName.startsWith(SRC) || SKIPPED.test(source.fileName)) {
      continue;
    }
    const visit = (node: ts.Node) => {
      if (insideVendorEmitter(node)) {
        return;
      }
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const emitter = emitterAt(checker, node, `${source.fileName.slice(SRC.length + 1)}:${line}`);
      if (emitter) {
        found.push(emitter);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const isResellerSubject = (emitter: Emitter) => emitter.actions.some((action) => RESELLER_SUBJECTS.test(action));

const scanned = await emitters();
const vendorCalls = scanned.filter((emitter) => VENDOR_EMITTERS.has(emitter.via));
const events = scanned.filter((emitter) => !VENDOR_EMITTERS.has(emitter.via));

test("the scan reaches every event the api records", () => {
  expect(events.length).toBeGreaterThan(300);
  expect(events.filter((emitter) => emitter.actions.length === 0).map((emitter) => emitter.at)).toEqual([]);
});

test("every event about data a reseller can own carries its reseller", () => {
  const missing = events
    .filter((emitter) => !PRINCIPAL_EMITTERS.has(emitter.via))
    .filter((emitter) => isResellerSubject(emitter) && emitter.resellerId !== "explicit")
    .map((emitter) => `${emitter.at} ${emitter.actions.join("|")} (${emitter.resellerId})`);
  expect(missing).toEqual([]);
});

test("the vendor emitters without a reseller never record an event about reseller data", () => {
  const leaking = vendorCalls.filter(isResellerSubject).map((emitter) => `${emitter.at} ${emitter.actions.join("|")}`);
  expect(leaking).toEqual([]);
});
