import { checkPages, report } from "./site-checks.ts";

const args = process.argv.slice(2);
const dist = args.find((arg) => !arg.startsWith("--")) ?? "dist";
process.exit(report(checkPages(dist, args.includes("--release")), "check-pages"));
