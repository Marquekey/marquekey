import { checkClaims, report } from "./site-checks.ts";

process.exit(report(checkClaims(process.argv[2] ?? "dist"), "check-claims"));
