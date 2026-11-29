import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { z } from "zod";

export const SDK_TS_REFERENCE_PAGE = "reference/sdk-typescript";
export const SDK_GO_REFERENCE_PAGE = "reference/sdk-go";

const SDK_TS_DIR = "packages/sdk-ts";
const SDK_GO_DIR = "packages/sdk-go";
const SKIPPED_GO_DIRECTORIES = ["/cmd/", "/internal/", "/testdata/"];
const GO_DOC_BYTES = 8 * 1024 * 1024;

const SdkPackageSchema = z.object({
  name: z.string(),
  exports: z.record(z.string(), z.union([z.string(), z.object({ default: z.string() }).loose()])),
});

interface EntryPoint {
  specifier: string;
  file: string;
}

function entryPoints(manifest: z.infer<typeof SdkPackageSchema>, directory: string): EntryPoint[] {
  return Object.entries(manifest.exports).map(([subpath, target]) => ({
    specifier: subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`,
    file: join(directory, typeof target === "string" ? target : target.default),
  }));
}

function isPrivateMember(member: ts.ClassElement): boolean {
  const modifiers = ts.canHaveModifiers(member) ? (ts.getModifiers(member) ?? []) : [];
  return (
    ts.isPrivateIdentifier(member.name ?? member) ||
    modifiers.some(
      (modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword,
    )
  );
}

function withoutBody(node: ts.Node & { body?: ts.Node }, source: ts.SourceFile): string {
  const end = node.body ? node.body.getStart(source) : node.getEnd();
  return source.text.slice(node.getStart(source), end).trim().replace(/;$/, "");
}

function classText(node: ts.ClassDeclaration, source: ts.SourceFile): string {
  const open = source.text.indexOf("{", node.name?.getEnd() ?? node.getStart(source));
  const header = source.text.slice(node.getStart(source), open).trim();
  const members = node.members
    .filter((member) => !isPrivateMember(member))
    .map((member) => {
      if (ts.isConstructorDeclaration(member) || ts.isMethodDeclaration(member) || ts.isAccessor(member)) {
        return `  ${withoutBody(member, source)};`;
      }
      return `  ${member
        .getText(source)
        .replace(/\s*=[^;]*;?$/, "")
        .replace(/;$/, "")};`;
    });
  return `${header} {\n${members.join("\n")}\n}`;
}

function declarationText(declaration: ts.Declaration, checker: ts.TypeChecker, symbol: ts.Symbol): string | null {
  const source = declaration.getSourceFile();
  if (ts.isFunctionDeclaration(declaration)) {
    return withoutBody(declaration, source);
  }
  if (ts.isClassDeclaration(declaration)) {
    return classText(declaration, source);
  }
  if (
    ts.isInterfaceDeclaration(declaration) ||
    ts.isTypeAliasDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration)
  ) {
    return declaration.getText(source);
  }
  if (ts.isVariableDeclaration(declaration)) {
    const keyword = declaration.parent.flags & ts.NodeFlags.Const ? "const" : "let";
    return `${keyword} ${symbol.getName()}: ${checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, declaration), undefined, ts.TypeFormatFlags.NoTruncation)}`;
  }
  return null;
}

function exportedText(symbol: ts.Symbol, checker: ts.TypeChecker): string {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const texts = (target.declarations ?? [])
    .map((declaration) => declarationText(declaration, checker, target))
    .filter((text): text is string => text !== null);
  return texts.join("\n\n");
}

function kindOf(symbol: ts.Symbol, checker: ts.TypeChecker): string {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (target.flags & ts.SymbolFlags.Class) {
    return "class";
  }
  if (target.flags & ts.SymbolFlags.Function) {
    return "function";
  }
  if (target.flags & ts.SymbolFlags.Enum) {
    return "enum";
  }
  if (target.flags & ts.SymbolFlags.Variable) {
    return "constant";
  }
  return "type";
}

export function renderTypeScriptReference(manifest: unknown, directory: string): string {
  const entries = entryPoints(SdkPackageSchema.parse(manifest), directory);
  const program = ts.createProgram(
    entries.map((entry) => entry.file),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
      customConditions: ["default"],
    },
  );
  const checker = program.getTypeChecker();
  const lines = [
    "---",
    "title: TypeScript SDK reference",
    "description: Every public export of the TypeScript SDK by entry point, generated from its declarations in this release.",
    "---",
    "",
    "This page is generated from the public entry points of `@marquekey/sdk` in this release. Each entry shows the signatures an app can import. See the [quickstarts](/quickstarts/overview) for how to use them.",
    "",
  ];
  for (const entry of entries) {
    const source = program.getSourceFile(entry.file);
    const module = source ? checker.getSymbolAtLocation(source) : undefined;
    if (!module) {
      throw new Error(`the entry point ${entry.file} of ${entry.specifier} has no exports`);
    }
    lines.push(`## ${entry.specifier}`, "");
    const exports = checker.getExportsOfModule(module).sort((a, b) => a.getName().localeCompare(b.getName()));
    for (const symbol of exports) {
      const text = exportedText(symbol, checker);
      if (text !== "") {
        lines.push(`### ${symbol.getName()}`, "", `A ${kindOf(symbol, checker)}.`, "", "```ts", text, "```", "");
      }
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function goCommand(directory: string, args: string[]): string {
  try {
    return execFileSync("go", args, {
      cwd: directory,
      encoding: "utf8",
      maxBuffer: GO_DOC_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GOTELEMETRY: "off", GOWORK: "off" },
    });
  } catch (error) {
    throw new Error(
      `the Go reference needs the go toolchain: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function renderGoReference(directory: string): string {
  const packages = goCommand(directory, ["list", "-f", "{{.ImportPath}}", "./..."])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !SKIPPED_GO_DIRECTORIES.some((skipped) => `${line}/`.includes(skipped)));
  const lines = [
    "---",
    "title: Go SDK reference",
    "description: Every exported identifier of the Go SDK by package, generated from its declarations in this release.",
    "---",
    "",
    "This page is generated with `go doc` from the packages of `marquekey.com/go` in this release. See the [Go quickstart](/quickstarts/go) for how to use them.",
    "",
  ];
  for (const importPath of packages) {
    lines.push(`## ${importPath}`, "", "```go", goCommand(directory, ["doc", "-all", importPath]).trimEnd(), "```", "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function typeScriptReferencePage(options: { repoRoot: string }): Promise<string> {
  const directory = join(options.repoRoot, SDK_TS_DIR);
  return renderTypeScriptReference(JSON.parse(await readFile(join(directory, "package.json"), "utf8")), directory);
}

export async function goReferencePage(options: { repoRoot: string }): Promise<string> {
  return renderGoReference(join(options.repoRoot, SDK_GO_DIR));
}
