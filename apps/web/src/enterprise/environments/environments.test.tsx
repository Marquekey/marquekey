import assert from "node:assert/strict";
import { test } from "node:test";
import "../../infra/testing.tsx";
import { type Environment, slugOfName, switchableEnvironments } from "./environments.queries.ts";

const { environmentStyle } = await import("@marquekey/ui/mode-switch.tsx");

const environment = (mode: Environment["mode"], productId: string, archivedAt: string | null = null): Environment => ({
  slug: mode.slice(2),
  mode,
  productId,
  name: mode,
  color: "#7c3aed",
  publicKey: null,
  archivedAt,
  createdAt: "2026-01-01T00:00:00Z",
});

test("the switch offers the active environments of the selected product", () => {
  const rows = [environment("e_staging", "a"), environment("e_qa", "b"), environment("e_old", "a", "2026-02-01")];
  assert.deepEqual(
    switchableEnvironments(rows, "a", "test").map((row) => row.mode),
    ["e_staging"],
  );
});

test("the switch repeats a mode once across products and keeps the current one even if archived", () => {
  const rows = [environment("e_staging", "a"), environment("e_staging", "b"), environment("e_old", "a", "2026-02-01")];
  assert.deepEqual(
    switchableEnvironments(rows, null, "e_old").map((row) => row.mode),
    ["e_staging", "e_old"],
  );
});

test("a slug comes from the name and fits the limit", () => {
  assert.equal(slugOfName("Pré Producción", 20), "pre-produccion");
  assert.equal(slugOfName("a very long environment name", 20), "a-very-long-environm");
});

test("the text over an environment color stays readable on dark and light colors", () => {
  assert.deepEqual(environmentStyle("#111827"), { backgroundColor: "#111827", color: "#ffffff" });
  assert.deepEqual(environmentStyle("#fde047"), { backgroundColor: "#fde047", color: "#000000" });
});

test("an environment that does not exist says so instead of loading forever", async () => {
  const { render } = await import("../../infra/testing.tsx");
  const { EnvironmentTrust } = await import("./environments.trust.tsx");
  const { environmentsQuery } = await import("./environments.queries.ts");
  const html = render(() => <EnvironmentTrust productId="prod_1" mode={"e_gone" as never} />, {
    seed: (client) =>
      client.setQueryData(environmentsQuery("ven_1").queryKey, { data: [environment("e_staging", "prod_1")] } as never),
  });
  assert.match(html, /This environment does not exist/);
});

test("the environments table has a name", async () => {
  const { render } = await import("../../infra/testing.tsx");
  const { Page } = await import("./environments.page.tsx");
  const { environmentsQuery } = await import("./environments.queries.ts");
  const { productsQuery } = await import("../../infra/product.queries.ts");
  const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme" }]);
      client.setQueryData(environmentsQuery("ven_1").queryKey, { data: [environment("e_staging", "prod_1")] } as never);
    },
  });
  assert.match(html, /aria-label="Environments"/);
});

test("the environments page starts on the product selected in the dashboard", async () => {
  const { render } = await import("../../infra/testing.tsx");
  const { Page } = await import("./environments.page.tsx");
  const { environmentsQuery } = await import("./environments.queries.ts");
  const { productsQuery } = await import("../../infra/product.queries.ts");
  const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
  const { productStore } = await import("../../infra/product.ts");
  productStore.set("ven_1", "prod_2");
  try {
    const html = render(Page, {
      seed: (client) => {
        client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
        client.setQueryData(productsQuery("ven_1").queryKey, [
          { id: "prod_1", name: "Nebula" },
          { id: "prod_2", name: "Orbit" },
        ]);
        client.setQueryData(environmentsQuery("ven_1").queryKey, {
          data: [environment("e_staging", "prod_2")],
        } as never);
      },
    });
    assert.match(html, /aria-label="Environments"/);
  } finally {
    productStore.set("ven_1", null);
  }
});

test("without products.environments an environment hides the writes on its data and keeps the writes that act in live", async () => {
  const { render } = await import("../../infra/testing.tsx");
  const { useCan } = await import("../../infra/can.ts");
  const { modeStore } = await import("../../infra/mode.ts");
  const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
  function Probe() {
    const canIssue = useCan("licenses:manage");
    const canArchive = useCan("products:manage", "write", "live");
    const canRead = useCan("licenses:manage", "read");
    return <p>{`issue=${canIssue} archive=${canArchive} read=${canRead}`}</p>;
  }
  const html = (status: "locked" | "enabled") =>
    render(Probe, {
      seed: (client) =>
        client.setQueryData(capabilitiesQuery.queryKey, {
          state: "valid",
          upgradeUrl: "",
          items: [
            {
              capability: "products.environments",
              status,
              tier: "enterprise",
              scope: "vendor",
              limitKey: null,
              limit: null,
            },
          ],
        } as never),
    });
  modeStore.set("e_staging" as never);
  try {
    assert.match(html("locked"), /issue=false archive=true read=true/);
    assert.match(html("enabled"), /issue=true archive=true read=true/);
  } finally {
    modeStore.set("test");
  }
});
