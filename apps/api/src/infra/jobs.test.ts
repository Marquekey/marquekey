import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { jobHandler } from "./jobs.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("jobs");

test("a job that fails inside a query logs the job and the failure without the parameters of the query", async () => {
  const lines: { event: string; data: unknown }[] = [];
  const handler = jobHandler(
    "events.purge",
    {
      run: () =>
        harness.db.execute(
          sql`insert into vendors (id, name, slug) values (${"ven_SENTINEL0000000000000000A"}, ${"sentinel-secret"}, null)`,
        ),
    },
    (event, data) => lines.push({ event, data }),
  );
  await expect(handler([{ id: "job-1" }])).rejects.toThrow();
  expect(JSON.stringify(lines)).not.toContain("sentinel-secret");
  expect(JSON.stringify(lines)).not.toContain("SENTINEL");
  expect(lines).toEqual([
    {
      event: "events.purge.failed",
      data: { jobId: "job-1", errorClass: expect.any(String), code: "23502" },
    },
  ]);
});
