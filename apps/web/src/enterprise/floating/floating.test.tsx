import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../../infra/testing.tsx";
import { type Lease, leasesQuery, poolOf, SEAT_STRIP_MAX, seatStrip } from "./floating.queries.ts";

const { LicenseLeases } = await import("./floating.leases.tsx");

const lease = (id: string, status: Lease["status"], kind: Lease["kind"] = "lease"): Lease => ({
  id,
  licenseId: "lic_1",
  activationId: `act_${id}`,
  hostname: `host-${id}`,
  instanceJkt: "jkt",
  kind,
  status,
  grantedAt: "2026-10-01T10:00:00Z",
  expiresAt: "2026-10-01T11:00:00Z",
  releasedAt: null,
});

test("the pool counts only live leases and flags a reduced pool", () => {
  const rows = [lease("a", "live"), lease("b", "live", "borrow"), lease("c", "expired"), lease("d", "released")];
  assert.deepEqual(poolOf(rows, 3), { taken: 2, borrowed: 1, free: 1, isOver: false });
  assert.deepEqual(poolOf(rows, 1), { taken: 2, borrowed: 1, free: 0, isOver: true });
});

test("the strip draws one seat per place, borrows first, and gives up on a huge pool", () => {
  const states = (taken: number, borrowed: number, size: number) =>
    seatStrip({ taken, borrowed }, size).map(({ state }) => state);
  assert.deepEqual(states(2, 1, 3), ["borrowed", "taken", "free"]);
  assert.deepEqual(states(3, 0, 2), ["taken", "taken", "taken"]);
  assert.deepEqual(seatStrip({ taken: 1, borrowed: 0 }, SEAT_STRIP_MAX + 1), []);
});

test("the leases of a license show the pool and offer the cut only on live ones", () => {
  const html = render(() => LicenseLeases({ licenseId: "lic_1", productId: "prod_1", resellerId: null, size: 5 }), {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        leasesQuery("lic_1").queryKey,
        infinite([lease("a", "live", "borrow"), lease("b", "expired")]),
      );
    },
  });
  assert.match(html, /of 5 concurrent instances in use/);
  assert.match(html, /host-a/);
  assert.match(html, /Borrow/);
  assert.equal(html.match(/Cut lease/g)?.length, 1);
});

test("the pool summary waits for every page and counts the live leases of all of them", () => {
  const released = Array.from({ length: 50 }, (_, index) => lease(`r${index}`, "released"));
  const live = Array.from({ length: 10 }, (_, index) => lease(`l${index}`, "live"));
  const first = render(() => LicenseLeases({ licenseId: "lic_1", productId: "prod_1", resellerId: null, size: 10 }), {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(leasesQuery("lic_1").queryKey, {
        pages: [{ data: released, nextCursor: "c1" }],
        pageParams: [null],
      });
    },
  });
  assert.doesNotMatch(first, /concurrent instances in use/);
  const all = render(() => LicenseLeases({ licenseId: "lic_1", productId: "prod_1", resellerId: null, size: 10 }), {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(leasesQuery("lic_1").queryKey, {
        pages: [
          { data: released, nextCursor: "c1" },
          { data: live, nextCursor: null },
        ],
        pageParams: [null, "c1"],
      });
    },
  });
  assert.match(all, /<span class="font-medium text-2xl tabular-nums">10<\/span> of 10 concurrent instances in use/);
});
