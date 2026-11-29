import { expect, test } from "bun:test";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const API_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const RUN_NOW = new Set([
  "map",
  "flatMap",
  "forEach",
  "filter",
  "some",
  "every",
  "find",
  "reduce",
  "then",
  "catch",
  "finally",
]);

type FunctionLike = ts.FunctionLikeDeclaration;

function sourceProgram() {
  const configPath = `${API_ROOT}tsconfig.json`;
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  const files = parsed.fileNames.filter(
    (file) => file.includes("/src/") && !file.endsWith(".test.ts") && !file.includes("/testing"),
  );
  return { program: ts.createProgram(files, parsed.options), files: new Set(files) };
}

function poolReadsInTransactions() {
  const { program, files } = sourceProgram();
  const checker = program.getTypeChecker();
  const known = new Map<FunctionLike, Set<number>>();
  const visiting = new Set<FunctionLike>();

  const declarationOf = (call: ts.CallExpression): FunctionLike | null => {
    const callee = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
    let symbol = checker.getSymbolAtLocation(callee);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    for (const declaration of symbol?.declarations ?? []) {
      if ((ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) && declaration.body) {
        return declaration;
      }
      const value = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
      if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) {
        return value;
      }
    }
    return null;
  };

  const isDeferred = (node: ts.Node) => {
    if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) {
      return false;
    }
    const { parent } = node;
    return !(
      ts.isCallExpression(parent) &&
      ts.isPropertyAccessExpression(parent.expression) &&
      RUN_NOW.has(parent.expression.name.text)
    );
  };

  const readsPool = (node: ts.Node, name: string) =>
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "db" &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name &&
    !(ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword);

  const passes = (argument: ts.Expression, name: string) => {
    if (ts.isIdentifier(argument)) {
      return argument.text === name;
    }
    if (!ts.isObjectLiteralExpression(argument)) {
      return false;
    }
    const spreadsIt = argument.properties.some(
      (property) =>
        ts.isSpreadAssignment(property) && ts.isIdentifier(property.expression) && property.expression.text === name,
    );
    const replacesDb = argument.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        property.name.getText() === "db",
    );
    return spreadsIt && !replacesDb;
  };

  const poolParameters = (fn: FunctionLike): Set<number> => {
    const cached = known.get(fn);
    if (cached) {
      return cached;
    }
    const found = new Set<number>();
    if (visiting.has(fn) || !fn.body) {
      return found;
    }
    visiting.add(fn);
    fn.parameters.forEach((parameter, index) => {
      if (ts.isIdentifier(parameter.name) && usesPool(fn.body as ts.Node, parameter.name.text).length > 0) {
        found.add(index);
      }
    });
    visiting.delete(fn);
    known.set(fn, found);
    return found;
  };

  const usesPool = (body: ts.Node, name: string): ts.Node[] => {
    const hits: ts.Node[] = [];
    const visit = (node: ts.Node) => {
      if (node !== body && isDeferred(node)) {
        return;
      }
      if (readsPool(node, name)) {
        hits.push(node);
      }
      if (ts.isCallExpression(node)) {
        const target = declarationOf(node);
        const parameters = target ? poolParameters(target) : new Set<number>();
        if (node.arguments.some((argument, index) => parameters.has(index) && passes(argument, name))) {
          hits.push(node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    return hits;
  };

  const transactionOn = (node: ts.Node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
      return null;
    }
    const owner = node.expression.expression;
    const callback = node.arguments[0];
    const isTransaction =
      node.expression.name.text === "transaction" &&
      ts.isPropertyAccessExpression(owner) &&
      owner.name.text === "db" &&
      ts.isIdentifier(owner.expression);
    if (!isTransaction || !callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
      return null;
    }
    const names = new Set([(owner.expression as ts.Identifier).text]);
    for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
      if (ts.isFunctionLike(up)) {
        for (const parameter of up.parameters) {
          if (ts.isIdentifier(parameter.name)) {
            names.add(parameter.name.text);
          }
        }
      }
    }
    return { callback, names };
  };

  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!files.has(file.fileName)) {
      continue;
    }
    const visit = (node: ts.Node) => {
      const transaction = transactionOn(node);
      for (const name of transaction?.names ?? []) {
        for (const hit of usesPool(transaction?.callback.body as ts.Node, name)) {
          const { line } = file.getLineAndCharacterOfPosition(hit.getStart());
          found.push(
            `${relative(API_ROOT, file.fileName)}:${line + 1} reads ${name}.db: ${hit.getText().split("\n")[0]}`,
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

test("no code inside a transaction reads through the pool of the deps that opened it", () => {
  expect(poolReadsInTransactions()).toEqual([]);
}, 120_000);
