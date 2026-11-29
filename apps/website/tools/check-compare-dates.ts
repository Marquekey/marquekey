import { MAX_ROW_AGE_DAYS, staleRows } from "../src/compare/compare.data.ts";

const stale = staleRows(new Date());
if (stale.length === 0) {
  console.log(`check-compare-dates: every row was checked in the last ${MAX_ROW_AGE_DAYS} days`);
  process.exit(0);
}
for (const item of stale) {
  console.error(`check-compare-dates: ${item.slug} (${item.row.checkedAt}, ${item.ageDays} days): ${item.row.claim}`);
}
process.exit(process.argv.includes("--block") ? 1 : 0);
