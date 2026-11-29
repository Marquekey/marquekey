import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { makeBrand } from "@marquekey/db/testing/brands.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { sendQueuedEmails } from "../emails/emails.send.ts";
import { enqueueTemplatedEmail } from "../infra/mailer.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";

const random = seededRandom("email-templates");
const harness = useHarness("emailtemplates");
const vendorId = fixtureId(random, "ven_");
const admin = (mode: "test" | "live" = "live", role: TestPrincipal["role"] = "admin"): TestPrincipal => ({
  vendorId,
  mode,
  resellerId: null,
  role,
});

interface Listed {
  keys: { emailKey: string; variables: string[]; templates: { locale: string; subject: string; source: string }[] }[];
}

async function productId() {
  const listed = await harness.request(admin("test", "owner"), "GET", "/v1/products");
  const [first] = (listed.json as { data: { id: string }[] }).data;
  if (first) {
    return first.id;
  }
  const created = await harness.request(admin("test", "owner"), "POST", "/v1/products", {
    slug: "acme-server",
    name: "Acme Server",
  });
  expect(created.json).toHaveProperty("id");
  return (created.json as { id: string }).id;
}

test("the catalog lists every email with its closed variables and a default in each language", async () => {
  const listed = await harness.request(admin(), "GET", "/v1/email-templates");
  expect(listed.status).toBe(200);
  const { keys } = listed.json as Listed;
  expect(keys.map((entry) => entry.emailKey)).toContain("license_key");
  const magic = keys.find((entry) => entry.emailKey === "magic_link");
  expect(magic?.variables).toEqual([
    "brand.name",
    "brand.supportEmail",
    "brand.supportUrl",
    "link.url",
    "link.minutes",
  ]);
  expect(magic?.templates.map((template) => [template.locale, template.source])).toEqual([
    ["en", "default"],
    ["es", "default"],
    ["pt-BR", "default"],
  ]);
});

test("only owners and admins edit templates", async () => {
  const body = { locale: "en", productId: null, subject: "s", bodyMd: "b" };
  expect((await harness.request(admin("live", "support"), "PUT", "/v1/email-templates/magic_link", body)).status).toBe(
    403,
  );
  expect((await harness.request(admin("live", "sales"), "GET", "/v1/email-templates")).status).toBe(403);
});

test("a template with a variable that the email does not have is refused with 422 and the name", async () => {
  const refused = await harness.request(admin(), "PUT", "/v1/email-templates/magic_link", {
    locale: "en",
    productId: null,
    subject: "Hi {{customer.name}}",
    bodyMd: "Go: {{link.url}}",
  });
  expect(refused.status).toBe(422);
  expect(refused.json).toMatchObject({ code: "template_variable_unknown", variable: "customer.name" });
  const preview = await harness.request(admin(), "POST", "/v1/email-templates/magic_link/preview", {
    locale: "en",
    productId: null,
    bodyMd: "{{license.key}}",
  });
  expect(preview.status).toBe(422);
  const unknownKey = await harness.request(admin(), "PUT", "/v1/email-templates/not_an_email", {
    locale: "en",
    productId: null,
    subject: "s",
    bodyMd: "b",
  });
  expect(unknownKey.status).toBe(400);
});

test("a subject with line breaks and a body over the limit are refused", async () => {
  const lines = await harness.request(admin(), "PUT", "/v1/email-templates/magic_link", {
    locale: "en",
    productId: null,
    subject: "one\ntwo",
    bodyMd: "{{link.url}}",
  });
  expect(lines.status).toBe(400);
  const long = await harness.request(admin(), "PUT", "/v1/email-templates/magic_link", {
    locale: "en",
    productId: null,
    subject: "s",
    bodyMd: "x".repeat(10_001),
  });
  expect(long.status).toBe(400);
});

test("the product template wins over the vendor one, which wins over the default, per language", async () => {
  const product = await productId();
  const put = (productId: string | null, locale: string, subject: string) =>
    harness.request(admin(), "PUT", "/v1/email-templates/magic_link", {
      locale,
      productId,
      subject,
      bodyMd: "Enter: [here]({{link.url}}) ({{link.minutes}} min)",
    });
  expect((await put(null, "en", "Vendor subject")).json).toMatchObject({ source: "vendor", productId: null });
  expect((await put(product, "en", "Product subject")).json).toMatchObject({ source: "product", productId: product });
  const subjectOf = async (locale: "en" | "es", forProduct: string | null) => {
    const id = await harness.db.transaction((tx) =>
      enqueueTemplatedEmail(tx, harness.deps, {
        key: "magic_link",
        to: "customer@buyer.test",
        locale,
        vendor: { id: vendorId, mode: "live" },
        productId: forProduct,
        values: { "link.url": "https://store.test/x", "link.minutes": "15" },
      }),
    );
    const [row] = await harness
      .request(admin(), "GET", `/v1/email-outbox/${id}`)
      .then((r) => [r.json as { subject: string }]);
    return row?.subject;
  };
  expect(await subjectOf("en", product)).toBe("Product subject");
  expect(await subjectOf("en", null)).toBe("Vendor subject");
  expect(await subjectOf("es", product)).toBe("Tu enlace para entrar");
  const listed = (await harness.request(admin(), "GET", `/v1/email-templates?productId=${product}`)).json as Listed;
  expect(listed.keys.find((entry) => entry.emailKey === "magic_link")?.templates[0]).toMatchObject({
    subject: "Product subject",
    source: "product",
  });
  const reset = await harness.request(
    admin(),
    "DELETE",
    `/v1/email-templates/magic_link?locale=en&productId=${product}`,
  );
  expect(reset.status).toBe(200);
  expect(await subjectOf("en", product)).toBe("Vendor subject");
  const recorded = await harness.db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "email_template.updated")));
  expect(recorded).toHaveLength(3);
});

test("a template of another product or an unknown product is not found", async () => {
  const other = await harness.request(admin(), "PUT", "/v1/email-templates/magic_link", {
    locale: "en",
    productId: "prod_01KDVD0000000000000000XXXX",
    subject: "s",
    bodyMd: "{{link.url}}",
  });
  expect(other.status).toBe(404);
});

test("the preview renders the unsaved text with sample data and the brand, escaped", async () => {
  const preview = await harness.request(admin(), "POST", "/v1/email-templates/license_key/preview", {
    locale: "es",
    productId: null,
    subject: "Key for {{product.name}}",
    bodyMd: "<b>x</b> **{{license.key}}** [portal]({{portal.url}})",
  });
  expect(preview.status).toBe(200);
  const body = preview.json as { subject: string; html: string; text: string };
  expect(body.subject).toBe("Key for Acme Server");
  expect(body.html).toContain("&lt;b&gt;x&lt;/b&gt;");
  expect(body.html).toContain("<strong>mk_test_SAMPLE-KEY-0000-0000</strong>");
  expect(body.text).toContain("portal: https://portal.example.com");
});

test("Send test queues the email to the own address of the user and the job delivers it, also in test mode", async () => {
  await harness.db.transaction((tx) =>
    writeInstanceSecret(
      tx,
      harness.deps,
      "smtp",
      JSON.stringify({
        host: "smtp.instance.test",
        port: 587,
        security: "starttls",
        username: null,
        password: null,
        from: "noreply@instance.test",
      }),
      harness.deps.now(),
    ),
  );
  for (const mode of ["live", "test"] as const) {
    const sent = await harness.request(admin(mode), "POST", "/v1/email-templates/order_ready/send-test", {
      locale: "pt-BR",
      productId: null,
    });
    expect(sent.status).toBe(200);
    const { id, to } = sent.json as { id: string; to: string };
    const [row] = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
    expect(row).toMatchObject({ status: "pending", mode });
    await sendQueuedEmails(harness.deps);
    const delivered = (harness.deps.mail as unknown as { sent: { mail: { to: string; subject: string } }[] }).sent;
    expect(delivered.at(-1)?.mail.to).toBe(to);
    expect(delivered.at(-1)?.mail.subject).toContain("pedido");
  }
});

test("a reseller admin reads the templates and texts of the product and previews them with its own brand, never edits", async () => {
  const resellerVendor = fixtureId(random, "ven_");
  const resellerId = fixtureId(random, "rsl_");
  const member: TestPrincipal = { vendorId: resellerVendor, mode: "test", resellerId, credential: "cookie" };
  expect((await harness.request(member, "GET", "/v1/email-templates")).status).toBe(200);
  expect((await harness.request(member, "GET", "/v1/text-overrides")).status).toBe(200);
  const ctx = (seller: string | null) =>
    createFixtureContext(harness.sql, {
      seed: `email-templates:brand:${seller ?? "vendor"}`,
      tenant: { vendorId: resellerVendor, productId: "", mode: "test", resellerId: seller },
    });
  await makeBrand(ctx(null), { name: "Vendor Brand Qx" });
  await makeBrand(ctx(resellerId), { name: "Partner Brand Qx" });
  const preview = await harness.request(member, "POST", "/v1/email-templates/license_key/preview", {
    locale: "en",
    productId: null,
  });
  expect(preview.status).toBe(200);
  expect(preview.text).toContain("Partner Brand Qx");
  expect(preview.text).not.toContain("Vendor Brand Qx");
  const edit = await harness.request(member, "PUT", "/v1/email-templates/license_key", {
    locale: "en",
    productId: null,
    subject: "No",
    bodyMd: "No",
  });
  expect(edit.status).toBe(403);
});
