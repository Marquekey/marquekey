import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyLicenseText,
  goModules,
  isAllowedExpression,
  licenseProblems,
  npmDependencies,
  parseExceptions,
} from "../licenses.ts";
import { write } from "./release.fixtures.ts";

const created: string[] = [];

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "marquekey-licenses-"));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SPDX expressions: permissive ids, OR with one permissive side, AND with all permissive", () => {
  expect(isAllowedExpression("MIT")).toBe(true);
  expect(isAllowedExpression("(MIT OR CC0-1.0)")).toBe(true);
  expect(isAllowedExpression("GPL-2.0-only OR MIT")).toBe(true);
  expect(isAllowedExpression("MIT AND GPL-3.0-only")).toBe(false);
  expect(isAllowedExpression("Apache-2.0 WITH LLVM-exception")).toBe(true);
  expect(isAllowedExpression("LGPL-3.0-or-later")).toBe(false);
  expect(isAllowedExpression("SSPL-1.0")).toBe(false);
  expect(() => isAllowedExpression("(MIT")).toThrow();
});

test("copyleft is forbidden, other unknown licenses are not allowed, a missing license is unknown", () => {
  const dependency = (license: string) => ({ ecosystem: "npm" as const, name: "x", version: "1.0.0", license });
  const reasons = licenseProblems(
    ["GPL-3.0-only", "AGPL-3.0-or-later", "SSPL-1.0", "LGPL-2.1-only", "Commercial", "UNKNOWN", "MIT"].map(dependency),
  ).map((problem) => `${problem.dependency.license}:${problem.reason}`);
  expect(reasons).toEqual([
    "GPL-3.0-only:forbidden",
    "AGPL-3.0-or-later:forbidden",
    "SSPL-1.0:forbidden",
    "LGPL-2.1-only:not allowed",
    "Commercial:not allowed",
    "UNKNOWN:unknown",
  ]);
});

test("an exception names the package and its exact license", () => {
  const exceptions = parseExceptions("# reviewed\n@img/libvips LGPL-3.0-or-later\n");
  const dependency = {
    ecosystem: "npm" as const,
    name: "@img/libvips",
    version: "1.0.0",
    license: "LGPL-3.0-or-later",
  };
  expect(licenseProblems([dependency], exceptions)).toEqual([]);
  expect(licenseProblems([{ ...dependency, license: "GPL-3.0-only" }], exceptions)).toHaveLength(1);
});

test("license texts are classified, copyleft first", () => {
  expect(classifyLicenseText("Apache License\n  Version 2.0, January 2004")).toBe("Apache-2.0");
  expect(classifyLicenseText("Permission is hereby granted, free of charge, to any person")).toBe("MIT");
  expect(classifyLicenseText("Redistribution and use in source and binary forms ... Neither the name")).toBe(
    "BSD-3-Clause",
  );
  expect(classifyLicenseText("GNU GENERAL PUBLIC LICENSE Version 3")).toBe("GPL");
  expect(classifyLicenseText("GNU AFFERO GENERAL PUBLIC LICENSE")).toBe("AGPL");
  expect(classifyLicenseText("Permission is hereby granted... GNU GENERAL PUBLIC LICENSE")).toBe("GPL");
  expect(classifyLicenseText("All rights reserved.")).toBeUndefined();
});

test("npm packages are found in the bun store, scoped and nested; workspace links are skipped", () => {
  const root = folder();
  write(root, {
    "package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    "packages/app/package.json": JSON.stringify({ name: "@x/app", license: "SEE LICENSE IN LICENSE.md" }),
    "node_modules/.bun/left-pad@1.0.0/node_modules/left-pad/package.json": JSON.stringify({
      name: "left-pad",
      version: "1.0.0",
      license: "WTFPL",
    }),
    "node_modules/.bun/@s+gpl@2.0.0/node_modules/@s/gpl/package.json": JSON.stringify({
      name: "@s/gpl",
      version: "2.0.0",
      licenses: [{ type: "GPL-2.0-only" }],
    }),
    "node_modules/plain/package.json": JSON.stringify({ name: "plain", version: "3.0.0" }),
    "node_modules/plain/LICENSE": "Permission is hereby granted, free of charge, to any person",
    "node_modules/plain/node_modules/inner/package.json": JSON.stringify({
      name: "inner",
      version: "4.0.0",
      license: { type: "ISC" },
    }),
  });
  symlinkSync(join(root, "packages/app"), join(root, "node_modules/app"));
  const found = npmDependencies(root)
    .map((dependency) => `${dependency.name}@${dependency.version}:${dependency.license}`)
    .sort();
  expect(found).toEqual(["@s/gpl@2.0.0:(GPL-2.0-only)", "inner@4.0.0:ISC", "left-pad@1.0.0:WTFPL", "plain@3.0.0:MIT"]);
});

test("Go modules come from go.work, in a block or on one line", () => {
  const root = folder();
  write(root, { "go.work": "go 1.27.3\n\nuse (\n\t./apps/cli\n\t./packages/sdk-go\n)\nuse ./tools/x\n" });
  expect(goModules(root)).toEqual([join(root, "apps/cli"), join(root, "packages/sdk-go"), join(root, "tools/x")]);
});
