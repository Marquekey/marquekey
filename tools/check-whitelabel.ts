import { buildAndScan } from "./whitelabel-checks.ts";

const apps = process.argv.slice(2);
if (apps.length === 0) {
  console.error("usage: bun tools/check-whitelabel.ts <app> [<app>...]");
  process.exit(1);
}
let failed = false;
for (const app of apps) {
  const { built, offenders } = buildAndScan(app);
  if (!built) {
    console.error(`check-whitelabel: the build of ${app} failed`);
    failed = true;
  } else if (offenders.length > 0) {
    console.error(`check-whitelabel: ${app} shows the brand in ${offenders.join(", ")}`);
    failed = true;
  } else {
    console.log(`check-whitelabel: ${app} build has no brand name`);
  }
}
process.exit(failed ? 1 : 0);
