import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dir, "..");
const FIELD_PREFIX = /^([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*|\{[A-Za-z]+\}): /;
const OPENAPI = join(import.meta.dir, "../../../cli/internal/api/openapi.json");
const AUTH_FIELDS = ["email", "password", "newPassword", "currentPassword", "returnPath"];

const NOT_A_BODY_FIELD: Record<string, string> = {
  "infra/authz.ts Marquekey-Mode": "a header",
  "enterprise/environments/environments.access.ts Marquekey-Mode": "a header",
  "infra/idempotency.ts Idempotency-Key": "a header",
  "infra/pagination.ts cursor": "a query parameter",
  "infra/pagination.ts limit": "a query parameter",
  "notification-deliveries/notification-deliveries.email.ts Critical": "the subject prefix of an email",
  "catalog/catalog.import.ts featureCode": "a field of one item of limits, named by its code",
  "enterprise/audit/audit.search.ts data": "a query parameter",
  "licenses/licenses.bulk.service.ts selection": "applying a preview sends no selection",
  "artifacts/artifacts.routes.ts filename": "a zod message; the validation hook names the field",
  "artifacts/artifacts.routes.ts config": "a zod message; the validation hook names the field",
  "enterprise/kms/kms.signer.ts kmsKeyId": "a path parameter",
  "stripe-connections/stripe-connections.service.ts confirm": "a query parameter",
  "providers/providers.service.ts confirm": "a query parameter",
  "test-data/test-data.service.ts confirm": "a query parameter",
  "enterprise/siem/siem.service.ts from": "a query parameter",
  "enterprise/distribution/distribution.issuers.ts kmsKeyId": "a path parameter",
  "enterprise/trust/trust.rotation.ts kmsKeyId": "a path parameter",
  "trials/trials.store.ts returnUrl": "a claim of the signed trial request",
  "notification-deliveries/notification-deliveries.service.ts eventType": "an item of a list of switches",
  "infra/host-routing.ts {header}": "a header",
  "infra/cron.ts {field}": "a field of a cron expression",
  "settings/settings.service.ts {name}": "the name of a setting inside the list of changes",
  "catalog/catalog.limits.ts {key}": "the code of a limit, not a field",
  "enterprise/siem/siem.providers.ts {field}": "the adapter returns its field and the service sends it as setting",
};

interface Schema {
  $ref?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}

interface OpenApi {
  paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: Schema }> } }>>;
  components?: { schemas?: Record<string, Schema> };
}

const openApi = JSON.parse(await readFile(OPENAPI, "utf8")) as OpenApi;

function resolved(schema: Schema): Schema {
  let current = schema;
  while (current.$ref) {
    current = openApi.components?.schemas?.[current.$ref.split("/").at(-1) ?? ""] ?? {};
  }
  return current;
}

function collectBodyPaths(schema: Schema, prefix: string, into: Set<string>, depth: number) {
  const current = resolved(schema);
  if (depth > 8) {
    return;
  }
  for (const part of [...(current.anyOf ?? []), ...(current.oneOf ?? []), ...(current.allOf ?? [])]) {
    collectBodyPaths(part, prefix, into, depth + 1);
  }
  for (const [name, property] of Object.entries(current.properties ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    into.add(path);
    collectBodyPaths(property, path, into, depth + 1);
  }
  if (current.items && prefix) {
    collectBodyPaths(current.items, `${prefix}.*`, into, depth + 1);
  }
}

const BODY_PATHS = new Set<string>(AUTH_FIELDS);
for (const operations of Object.values(openApi.paths)) {
  for (const operation of Object.values(operations)) {
    for (const content of Object.values(operation.requestBody?.content ?? {})) {
      collectBodyPaths(content.schema, "", BODY_PATHS, 0);
    }
  }
}

const BODY_FIELD_OF: Record<string, string> = {
  "infra/auth-handler.ts password": "newPassword",
  "enterprise/reports/reports.runs.ts schedules": "schedule",
};

interface Offender {
  at: string;
  reason: string;
}

async function sourceFiles(): Promise<string[]> {
  const entries = await readdir(SRC, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !/\/(testing|test)\//.test(file));
}

function isDefineMessage(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "defineMessage";
}

function isAppError(node: ts.Node): node is ts.NewExpression {
  return ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "AppError";
}

function expressionOf(node: ts.Node): ts.Node {
  let current = node;
  while (
    current.parent &&
    (ts.isParenthesizedExpression(current.parent) ||
      (ts.isConditionalExpression(current.parent) && current.parent.condition !== current))
  ) {
    current = current.parent;
  }
  return current;
}

function messageErrorOf(node: ts.Node): ts.NewExpression | undefined {
  const value = expressionOf(node);
  const parent = value.parent;
  return parent && isAppError(parent) && parent.arguments?.[1] === value ? parent : undefined;
}

function mappedEntryOf(node: ts.Node): ts.ObjectLiteralExpression | undefined {
  const property = node.parent;
  return property &&
    ts.isPropertyAssignment(property) &&
    ts.isIdentifier(property.name) &&
    property.name.text === "message" &&
    ts.isObjectLiteralExpression(property.parent)
    ? property.parent
    : undefined;
}

function settingProblem(extra: ts.Node | undefined, field: string, file: string): string | undefined {
  if (!extra || !ts.isObjectLiteralExpression(extra)) {
    return "the AppError has no extra object with a setting";
  }
  const setting = extra.properties.find(
    (property) => property.name && ts.isIdentifier(property.name) && property.name.text === "setting",
  );
  if (!setting) {
    return "the AppError has no setting";
  }
  if (field.startsWith("{") || !ts.isPropertyAssignment(setting) || !ts.isStringLiteralLike(setting.initializer)) {
    return undefined;
  }
  const value = setting.initializer.text;
  const isNamed = value === field || value.endsWith(`.${field}`) || value === BODY_FIELD_OF[`${file} ${field}`];
  if (!isNamed) {
    return `the setting ${value} is not the field ${field}`;
  }
  if (!BODY_PATHS.has(value.replace(/\.\d+(?=\.|$)/g, ".*"))) {
    return `the setting ${value} is not a field of a request body`;
  }
  return undefined;
}

function usesOf(source: ts.SourceFile, name: string): ts.NewExpression[] {
  const uses: ts.NewExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === name && !ts.isVariableDeclaration(node.parent)) {
      const error = messageErrorOf(node);
      if (error) {
        uses.push(error);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

function fieldOf(node: ts.Node): string | undefined {
  if (!isDefineMessage(node) || !node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0])) {
    return undefined;
  }
  return FIELD_PREFIX.exec(node.arguments[0].text)?.[1];
}

function errorsOf(source: ts.SourceFile, node: ts.Node): ts.NewExpression[] {
  const direct = messageErrorOf(node);
  if (direct) {
    return [direct];
  }
  const declaration = expressionOf(node).parent;
  return declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
    ? usesOf(source, declaration.name.text)
    : [];
}

function extrasOf(source: ts.SourceFile, node: ts.Node): (ts.Node | undefined)[] {
  const mapped = mappedEntryOf(node);
  return mapped ? [mapped] : errorsOf(source, node).map((error) => error.arguments?.[3]);
}

function messageOffenders(source: ts.SourceFile, file: string, node: ts.Node, field: string): Offender[] {
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const at = `${file}:${line} ${field}`;
  const extras = extrasOf(source, node);
  if (extras.length === 0) {
    return [{ at, reason: "the message does not reach an AppError of this file" }];
  }
  return extras.flatMap((extra) => {
    const reason = settingProblem(extra, field, file);
    return reason ? [{ at, reason }] : [];
  });
}

function offendersOf(source: ts.SourceFile, file: string): Offender[] {
  const offenders: Offender[] = [];
  const visit = (node: ts.Node) => {
    const field = fieldOf(node);
    if (field !== undefined && NOT_A_BODY_FIELD[`${file} ${field}`] === undefined) {
      offenders.push(...messageOffenders(source, file, node, field));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offenders;
}

test("an error whose message names a field carries that field as its setting", async () => {
  const files = await sourceFiles();
  const offenders: Offender[] = [];
  for (const path of files) {
    const file = relative(SRC, path);
    const source = ts.createSourceFile(file, await readFile(path, "utf8"), ts.ScriptTarget.ESNext, true);
    offenders.push(...offendersOf(source, file));
  }
  expect(files.length).toBeGreaterThan(100);
  expect(offenders).toEqual([]);
});
