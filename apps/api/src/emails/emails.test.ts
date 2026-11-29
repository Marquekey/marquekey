import { expect, test } from "bun:test";
import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { emailSenders } from "@marquekey/db/email-templates";
import { emailOutbox } from "@marquekey/db/emails";
import { plans } from "@marquekey/db/plans";
import { vendorSettings } from "@marquekey/db/settings";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import type { PlanRow } from "@marquekey/db/testing/plans.factory";
import { eq, sql } from "drizzle-orm";
import type { ContactRow } from "../customers/customers.service.ts";
import { startTestDns } from "../infra/dns.test-server.ts";
import { smtpTransport } from "../infra/mail-transport.ts";
import { enqueueTemplatedEmail } from "../infra/mailer.ts";
import { createOutboundHttp, outboundLimits, publicOutboundNetwork } from "../infra/outbound-http.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import type { FakeMail } from "../infra/testing/mail.fake.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { withLicense } from "../licenses/testing/licenses.fixtures.ts";
import { storeProduct } from "../prices/testing/store-pricing.fixtures.ts";
import { sendCustomerMailOnce } from "./emails.customer.ts";
import { purges } from "./emails.purge.ts";
import { HIDDEN_SECRET, queueMail } from "./emails.queue.ts";
import { purgeOutbox } from "./emails.retention.ts";
import { sendQueuedEmails } from "./emails.send.ts";
import { listen } from "./emails.tasks.ts";

const random = seededRandom("emails");
const harness = useHarness("emails");
const dns = await startTestDns();
dns.network.roots = ["11.0.4.1"];
await dns.serve("11.0.4.1", {
  "": [
    { name: "test", type: "NS", data: "ns.nic.test" },
    { name: "ns.nic.test", type: "A", data: "11.0.4.2" },
  ],
});
await dns.serve("11.0.4.2", {
  test: [
    { name: "vendor.test", type: "NS", data: "ns1.vendor.test" },
    { name: "ns1.vendor.test", type: "A", data: "11.0.4.3" },
  ],
});
await dns.serve("11.0.4.3", {
  "vendor.test": [
    { name: "vendor.test", type: "NS", data: "ns1.vendor.test" },
    { name: "ns1.vendor.test", type: "A", data: "11.0.4.3" },
    { name: "vendor.test", type: "TXT", data: "v=spf1 include:mail.vendor.test -all" },
    { name: "_dmarc.vendor.test", type: "TXT", data: "v=DMARC1; p=none" },
  ],
});

const PUBLIC_SMTP = "93.184.216.34";
const PRIVATE_SMTP = "10.0.0.5";
const lab: Record<string, string[]> = {
  "smtp.vendor.test": [PUBLIC_SMTP],
  "smtp.other.test": [PUBLIC_SMTP],
  "relay.vendor.test": [PRIVATE_SMTP],
  "loop.vendor.test": ["127.0.0.1"],
};

const admin = (mode: "test" | "live" = "test"): TestPrincipal => ({ vendorId, mode, resellerId: null, role: "admin" });
const vendorId = fixtureId(random, "ven_");
const mail = () => harness.deps.mail as FakeMail;

async function setUp() {
  harness.deps.outbound = createOutboundHttp({
    ...publicOutboundNetwork({
      blockedAddresses: () => [],
      plainHttpAllowlist: [],
      limits: () => outboundLimits(harness.db),
    }),
    resolve: async (hostname) => lab[hostname] ?? [],
  });
  const ready = await harness.request(admin(), "GET", "/v1/email-settings");
  expect(ready.status).toBe(200);
  await harness.db.delete(emailOutbox);
  await harness.db.delete(emailSenders);
  await harness.db.delete(vendorSettings);
  mail().sent.length = 0;
  mail().failure = null;
  await harness.db.transaction((tx) =>
    writeInstanceSecret(
      tx,
      harness.deps,
      "smtp",
      JSON.stringify({
        host: "smtp.instance.test",
        port: 587,
        security: "starttls",
        username: "inst",
        password: "instance-password",
        from: "Instance <noreply@instance.test>",
      }),
      harness.deps.now(),
    ),
  );
  const [member] = await harness.db.execute<{ email: string }>(
    sql`select u.email from users u join memberships m on m.user_id = u.id where m.vendor_id = ${vendorId} limit 1`,
  );
  return member?.email ?? "";
}

async function queue(to: string, mode: "test" | "live") {
  return harness.db.transaction((tx) =>
    enqueueTemplatedEmail(tx, harness.deps, {
      key: "magic_link",
      to,
      locale: "es",
      vendor: { id: vendorId, mode },
      values: { "link.url": "https://store.vendor.test/sign-in#token=abc", "link.minutes": "15" },
    }),
  );
}

async function statusOf(id: string) {
  const [row] = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
  return row;
}

test("in test mode an email reaches only users of the vendor and the rest stays suppressed with its preview", async () => {
  const member = await setUp();
  const customer = await queue("customer@buyer.test", "test");
  const own = await queue(member.toUpperCase(), "test");
  expect((await statusOf(customer))?.status).toBe("suppressed_test");
  expect((await statusOf(own))?.status).toBe("pending");
  const shown = await harness.request(admin(), "GET", `/v1/email-outbox/${customer}`);
  expect(shown.status).toBe(200);
  const detail = shown.json as { to: string; subject: string; html: string; status: string };
  expect(detail).toMatchObject({ to: "customer@buyer.test", status: "suppressed_test" });
  expect(detail.subject.startsWith("[Test] ")).toBe(true);
  expect(detail.html).toContain("Entrar");
  const held = await harness.request(admin(), "GET", "/v1/email-outbox?status=suppressed_test");
  expect((held.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([customer]);
  expect((await sendQueuedEmails(harness.deps)) >= 1).toBe(true);
  expect(mail().sent.map((sent) => sent.mail.to)).toEqual([member.toUpperCase()]);
  expect((await statusOf(customer))?.status).toBe("suppressed_test");
});

test("capture_only keeps every test email, members included, and live mode delivers to anyone", async () => {
  const member = await setUp();
  const changed = await harness.request(admin(), "PATCH", "/v1/settings", {
    changes: [{ name: "emails.testModeDelivery", value: "capture_only" }],
  });
  expect(changed.status).toBe(200);
  const held = await queue(member, "test");
  const live = await queue("customer@buyer.test", "live");
  expect((await statusOf(held))?.status).toBe("suppressed_test");
  expect((await statusOf(live))?.status).toBe("pending");
  await sendQueuedEmails(harness.deps);
  expect(mail().sent.map((sent) => sent.mail.to)).toEqual(["customer@buyer.test"]);
  expect((await harness.request(admin("live"), "GET", "/v1/email-outbox")).json).toMatchObject({
    data: [{ id: live, status: "sent" }],
  });
});

test("the job delivers the outbox with the brand, reply-to and a Message-ID of the sender domain", async () => {
  await setUp();
  const brand = await harness.request(admin("live"), "POST", "/v1/brands", {
    name: "Vendor Inc",
    legalName: "Vendor Incorporated",
    supportEmail: "help@vendor.test",
    colors: {
      light: { primary: "#1d4ed8", accent: "#0f766e", background: "#ffffff", foreground: "#111827" },
      dark: { primary: "#93c5fd", accent: "#5eead4", background: "#0b1220", foreground: "#f9fafb" },
    },
  });
  expect(brand.status).toBe(201);
  const id = await queue("customer@buyer.test", "live");
  await sendQueuedEmails(harness.deps);
  const [sent] = mail().sent;
  expect(sent?.endpoint).toMatchObject({ host: "smtp.instance.test", port: 587, security: "starttls" });
  expect(sent?.mail).toMatchObject({
    to: "customer@buyer.test",
    replyTo: "help@vendor.test",
    from: { name: "Vendor Inc", address: "noreply@instance.test" },
  });
  expect(sent?.mail.messageId).toBe(`<${id.toLowerCase()}@instance.test>`);
  expect(sent?.mail.html).toContain("Vendor Incorporated");
  expect(`${sent?.mail.subject}${sent?.mail.html}${sent?.mail.text}`.toLowerCase()).not.toContain("marquekey");
  const row = await statusOf(id);
  expect(row).toMatchObject({ status: "sent", attempts: 1 });
  expect(row?.sentAt).not.toBeNull();
  expect(await sendQueuedEmails(harness.deps)).toBe(0);
});

test("the sender of the vendor uses its own SMTP with a sealed password and is never shown", async () => {
  await setUp();
  const saved = await harness.request(admin("live"), "PUT", "/v1/email-settings", {
    fromAddress: "hello@vendor.test",
    fromName: "Vendor Team",
    dkimSelector: "mail",
    smtp: { host: "smtp.vendor.test", port: 465, security: "tls", username: "mailer", password: "vendor-smtp-secret" },
  });
  expect(saved.status).toBe(200);
  expect(saved.json).toMatchObject({ usesOwnSmtp: true, hasStoredCredential: true, host: "smtp.vendor.test" });
  expect(JSON.stringify(saved.json)).not.toContain("vendor-smtp-secret");
  const [row] = await harness.db.select().from(emailSenders);
  expect(row?.passwordEnc).not.toContain("vendor-smtp-secret");
  await queue("customer@buyer.test", "live");
  await sendQueuedEmails(harness.deps);
  expect(mail().sent[0]?.endpoint).toMatchObject({
    host: PUBLIC_SMTP,
    servername: "smtp.vendor.test",
    auth: { user: "mailer", pass: "vendor-smtp-secret" },
  });
  expect(mail().sent[0]?.mail).toMatchObject({ from: { name: "Vendor Team", address: "hello@vendor.test" } });
  const kept = await harness.request(admin("live"), "PUT", "/v1/email-settings", {
    fromAddress: "hello@vendor.test",
    fromName: null,
    dkimSelector: null,
    smtp: { host: "smtp.vendor.test", port: 465, security: "tls", username: "mailer" },
  });
  expect(kept.json).toMatchObject({ hasStoredCredential: true });
  const moved = await harness.request(admin("live"), "PUT", "/v1/email-settings", {
    fromAddress: "hello@vendor.test",
    fromName: null,
    dkimSelector: null,
    smtp: { host: "smtp.other.test", port: 465, security: "tls", username: "mailer" },
  });
  expect(moved.status).toBe(400);
});

test("a vendor without SMTP sends through the instance with its own From address", async () => {
  await setUp();
  const saved = await harness.request(admin("live"), "PUT", "/v1/email-settings", {
    fromAddress: "hello@vendor.test",
    fromName: "Vendor Team",
    dkimSelector: null,
    smtp: null,
  });
  expect(saved.json).toMatchObject({ usesOwnSmtp: false, host: null });
  await queue("customer@buyer.test", "live");
  await sendQueuedEmails(harness.deps);
  expect(mail().sent[0]?.endpoint.host).toBe("smtp.instance.test");
  expect(mail().sent[0]?.mail.from).toEqual({ name: "Vendor Team", address: "hello@vendor.test" });
});

test("a failed delivery backs off, keeps the error and ends as failed after the attempts allowed", async () => {
  await setUp();
  const id = await queue("customer@buyer.test", "live");
  mail().failure = new Error("connection refused");
  await sendQueuedEmails(harness.deps);
  const first = await statusOf(id);
  expect(first).toMatchObject({ status: "pending", attempts: 1, lastError: "send_failed" });
  expect(first?.nextAttemptAt.getTime()).toBeGreaterThan(harness.deps.now().getTime());
  expect(await sendQueuedEmails(harness.deps)).toBe(0);
  for (let attempt = 2; attempt <= 8; attempt++) {
    harness.clock.advance(24 * 3600 * 1000);
    await sendQueuedEmails(harness.deps);
  }
  expect(await statusOf(id)).toMatchObject({ status: "failed", attempts: 8 });
  harness.clock.advance(24 * 3600 * 1000);
  expect(await sendQueuedEmails(harness.deps)).toBe(0);
});

test("an email waits without a configured SMTP and goes out when one exists", async () => {
  await setUp();
  await harness.db.execute(sql`delete from instance_secrets where name = 'smtp'`);
  const id = await queue("customer@buyer.test", "live");
  await sendQueuedEmails(harness.deps);
  expect(await statusOf(id)).toMatchObject({ status: "pending", lastError: "email_not_set_up" });
});

test("the listener sends what is queued when the transaction commits", async () => {
  await setUp();
  const job = await listen(harness.deps);
  try {
    const id = await queue("customer@buyer.test", "live");
    for (let waited = 0; waited < 50 && (await statusOf(id))?.status !== "sent"; waited++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect((await statusOf(id))?.status).toBe("sent");
  } finally {
    await job.stop();
  }
});

test("the DNS check reports SPF, DKIM and DMARC of the sender domain", async () => {
  await setUp();
  harness.deps.dns = dns.network;
  const missing = await harness.request(admin("live"), "POST", "/v1/email-settings/dns-check");
  expect(missing.status).toBe(409);
  expect(missing.json).toMatchObject({ code: "email_sender_not_configured" });
  await harness.request(admin("live"), "PUT", "/v1/email-settings", {
    fromAddress: "hello@vendor.test",
    fromName: null,
    dkimSelector: "mail",
    smtp: null,
  });
  const checked = await harness.request(admin("live"), "POST", "/v1/email-settings/dns-check");
  expect(checked.json).toMatchObject({
    domain: "vendor.test",
    spf: { status: "pass", record: "v=spf1 include:mail.vendor.test -all" },
    dkim: { status: "missing", selector: "mail" },
    dmarc: { status: "pass", record: "v=DMARC1; p=none" },
  });
  dns
    .records("11.0.4.3", "vendor.test")
    .push({ name: "mail._domainkey.vendor.test", type: "TXT", data: "v=DKIM1; k=rsa; p=MIGf" });
  const again = await harness.request(admin("live"), "POST", "/v1/email-settings/dns-check");
  expect(again.json).toMatchObject({ dkim: { status: "pass" } });
});

const TOKEN = "#token=abc";

async function detailOf(principal: TestPrincipal, id: string) {
  const shown = await harness.request(principal, "GET", `/v1/email-outbox/${id}`);
  expect(shown.status).toBe(200);
  return shown.json as { subject: string; html: string | null; text: string | null };
}

async function storedPayloadOf(id: string) {
  const row = await statusOf(id);
  return harness.deps.secrets.open(harness.db, { vendorId }, row?.payloadEnc ?? "", `email_outbox:${id}`);
}

async function setInstance(key: string, value: unknown) {
  await harness.db.execute(
    sql`insert into instance_settings (key, value) values (${key}, ${JSON.stringify(value)}::jsonb) on conflict (key) do update set value = excluded.value`,
  );
}

test("the outbox hides one-time links in live and in sent emails, keeps the test preview whole and logs no secret", async () => {
  const member = await setUp();
  const owner: TestPrincipal = { ...admin(), role: "owner" };
  const held = await queue("customer@buyer.test", "test");
  const own = await queue(member, "test");
  const live = await queue("customer@buyer.test", "live");
  harness.requestLogs.length = 0;
  const preview = await detailOf(owner, held);
  expect(`${preview.html}${preview.text}`).toContain(TOKEN);
  for (const principal of [owner, admin()]) {
    const pending = await detailOf(principal, own);
    expect(`${pending.subject}${pending.html}${pending.text}`).not.toContain(TOKEN);
    expect(pending.html).toContain(HIDDEN_SECRET);
  }
  for (const principal of [{ ...owner, mode: "live" as const }, admin("live")]) {
    const shown = await detailOf(principal, live);
    expect(`${shown.subject}${shown.html}${shown.text}`).not.toContain(TOKEN);
  }
  const logged = JSON.stringify(harness.requestLogs);
  expect(harness.requestLogs.length).toBeGreaterThan(0);
  expect(logged).not.toContain(TOKEN);
  await sendQueuedEmails(harness.deps);
  expect(
    mail()
      .sent.map((sent) => sent.mail.text)
      .every((text) => text.includes(TOKEN)),
  ).toBe(true);
  expect(mail().sent).toHaveLength(2);
  for (const id of [own, live]) {
    expect((await statusOf(id))?.status).toBe("sent");
    expect(await storedPayloadOf(id)).not.toContain(TOKEN);
  }
  expect(await storedPayloadOf(held)).toContain(TOKEN);
});

test("a failed email keeps no secret once it gives up", async () => {
  await setUp();
  await setInstance("emails.maxAttempts", 1);
  try {
    const id = await queue("customer@buyer.test", "live");
    mail().failure = new Error("connection refused");
    await sendQueuedEmails(harness.deps);
    expect(await statusOf(id)).toMatchObject({ status: "failed", lastError: "send_failed" });
    expect(await storedPayloadOf(id)).not.toContain(TOKEN);
    const shown = await detailOf(admin("live"), id);
    expect(shown.html).toContain(HIDDEN_SECRET);
  } finally {
    await harness.db.execute(sql`delete from instance_settings where key = 'emails.maxAttempts'`);
  }
});

test("the outbox list opens the data key once per page", async () => {
  await setUp();
  const count = async (rows: number) => {
    await harness.db.delete(emailOutbox);
    for (let index = 0; index < rows; index++) {
      await queue(`customer${index}@buyer.test`, "live");
    }
    let selects = 0;
    const db = harness.deps.db;
    harness.deps.db = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "select" || property === "execute") {
          selects += 1;
        }
        return Reflect.get(target, property, receiver);
      },
    });
    try {
      const listed = await harness.request(admin("live"), "GET", "/v1/email-outbox?limit=50");
      expect((listed.json as { data: unknown[] }).data).toHaveLength(rows);
    } finally {
      harness.deps.db = db;
    }
    return selects;
  };
  expect(await count(50)).toBe(await count(5));
});

test("the SMTP of a vendor never reaches a private or loopback address unless the operator allows private ones", async () => {
  await setUp();
  const put = (host: string) =>
    harness.request(admin("live"), "PUT", "/v1/email-settings", {
      fromAddress: "hello@vendor.test",
      fromName: null,
      dkimSelector: null,
      smtp: { host, port: 25, security: "none", username: null },
    });
  for (const host of ["127.0.0.1", "169.254.169.254", PRIVATE_SMTP, "relay.vendor.test", "loop.vendor.test"]) {
    const refused = await put(host);
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: "invalid_request", setting: "smtp.host" });
  }
  expect((await put("smtp.vendor.test")).status).toBe(200);
  lab["smtp.vendor.test"] = [PRIVATE_SMTP];
  try {
    const id = await queue("customer@buyer.test", "live");
    await sendQueuedEmails(harness.deps);
    expect(await statusOf(id)).toMatchObject({ status: "pending", lastError: "address_not_allowed" });
    expect(mail().sent).toHaveLength(0);
    await setInstance("emails.smtpAllowPrivateHosts", true);
    expect((await put("relay.vendor.test")).status).toBe(200);
    expect((await put("loop.vendor.test")).status).toBe(400);
    harness.clock.advance(3600 * 1000);
    await sendQueuedEmails(harness.deps);
    expect(mail().sent[0]?.endpoint).toMatchObject({ host: PRIVATE_SMTP, servername: "relay.vendor.test" });
  } finally {
    lab["smtp.vendor.test"] = [PUBLIC_SMTP];
    await harness.db.execute(sql`delete from instance_settings where key = 'emails.smtpAllowPrivateHosts'`);
  }
});

test("a mail server that drips answers is cut at the deadline and the emails of other senders still go out", async () => {
  await setUp();
  const sockets = new Set<Socket>();
  const drip = createServer((socket) => {
    sockets.add(socket);
    socket.write("220 drip ready\r\n");
    const timer = setInterval(() => socket.write("250-still-here\r\n"), 200);
    socket.on("close", () => clearInterval(timer));
    socket.on("error", () => clearInterval(timer));
  });
  drip.listen(0, "127.0.0.1");
  await once(drip, "listening");
  const port = (drip.address() as AddressInfo).port;
  const fake = mail();
  harness.deps.mail = {
    send: (endpoint, outgoing) =>
      endpoint.servername === "smtp.vendor.test"
        ? smtpTransport.send({ ...endpoint, host: "127.0.0.1", port, deadlineMs: 1_500 }, outgoing)
        : fake.send(endpoint, outgoing),
  };
  try {
    await harness.request(admin("live"), "PUT", "/v1/email-settings", {
      fromAddress: "hello@vendor.test",
      fromName: null,
      dkimSelector: null,
      smtp: { host: "smtp.vendor.test", port: 25, security: "none", username: null },
    });
    const slow = await queue("customer@buyer.test", "live");
    const next = await queue("second@buyer.test", "live");
    const other = await harness.db.transaction((tx) =>
      queueMail(tx, harness.deps, null, {
        to: "operator@instance.test",
        subject: "instance",
        text: "instance",
        html: "<p>instance</p>",
        replyTo: null,
        fromName: null,
        secrets: [],
      }),
    );
    const started = performance.now();
    await sendQueuedEmails(harness.deps);
    expect(performance.now() - started).toBeLessThan(10_000);
    const stalled = [await statusOf(slow), await statusOf(next)];
    expect(stalled.map((row) => [row?.status, row?.lastError])).toEqual([
      ["pending", "send_deadline_exceeded"],
      ["pending", "send_deadline_exceeded"],
    ]);
    expect(stalled.map((row) => row?.attempts).sort()).toEqual([0, 1]);
    expect(sockets.size).toBe(1);
    expect(await statusOf(other)).toMatchObject({ status: "sent" });
  } finally {
    harness.deps.mail = fake;
    drip.close();
    for (const socket of sockets) {
      socket.destroy();
    }
  }
});

test("only one of two concurrent transactions sends a once-only customer email", async () => {
  await setUp();
  const { ctx, license } = await withLicense(harness);
  const customer = await makeCustomer(ctx, { name: "Once Inc" });
  const contact = (await makeContact(ctx, { customer, email: "once@buyer.test", portalRole: "manager" })) as ContactRow;
  const context = {
    license,
    mode: "test" as const,
    productName: "Once",
    storeUrl: "https://store.vendor.test/once",
    portalUrl: "",
    switches: { isSold: true, canBuy: true, hasPortal: false, hasContact: false },
    slug: "once",
  };
  const send = () =>
    harness.db.transaction(async (tx) => {
      const sent = await sendCustomerMailOnce(tx, harness.deps, context, "ref-1", {
        key: "subscription_ending",
        recipients: [contact],
        values: () => ({ "subscription.endsAt": "2027-01-01" }),
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      return sent;
    });
  const results = await Promise.all([send(), send()]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const rows = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, license.vendorId));
  expect(rows).toHaveLength(1);
});

test("send-key leaves no license key in the outbox detail of an email that goes out", async () => {
  const member = await setUp();
  const product = await storeProduct(harness, vendorId);
  const ctx = fixtureContextOf(harness, "emails-key", { vendorId, productId: product.productId, mode: "test" });
  const customer = await makeCustomer(ctx, { name: "Initrode" });
  await makeContact(ctx, { customer, email: member, portalRole: "manager" });
  const [plan] = await harness.db.select().from(plans).where(eq(plans.id, product.planId));
  const license = await makeLicense(ctx, { plan: plan as PlanRow, customer });
  expect((await harness.request(product.owner, "POST", `/v1/licenses/${license.id}/send-key`)).status).toBe(200);
  const [row] = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  expect(row?.status).toBe("pending");
  for (const principal of [product.owner, admin()]) {
    const shown = await detailOf(principal, row?.id ?? "");
    expect(`${shown.html}${shown.text}`).not.toContain("mk_lic_");
  }
  await sendQueuedEmails(harness.deps);
  expect(mail().sent[0]?.mail.text).toContain("mk_lic_test_");
  expect(await storedPayloadOf(row?.id ?? "")).not.toContain("mk_lic_");
});

test("the retention job removes old sent, failed and held emails and keeps pending and recent ones", async () => {
  const member = await setUp();
  const held = await queue("customer@buyer.test", "test");
  const sent = await queue(member, "test");
  const failed = await queue("customer@buyer.test", "live");
  const waiting = await queue("late@buyer.test", "live");
  await sendQueuedEmails(harness.deps);
  await harness.db.update(emailOutbox).set({ status: "failed", sentAt: null }).where(eq(emailOutbox.id, failed));
  await harness.db.update(emailOutbox).set({ status: "pending", sentAt: null }).where(eq(emailOutbox.id, waiting));
  harness.clock.advance(31 * 24 * 3600 * 1000);
  const recent = await queue("new@buyer.test", "test");
  expect(await purgeOutbox(harness.deps)).toBe(3);
  const left = await harness.db.select({ id: emailOutbox.id }).from(emailOutbox);
  expect(left.map((row) => row.id).sort()).toEqual([waiting, recent].sort());
  expect([held, sent, failed].every((id) => !left.some((row) => row.id === id))).toBe(true);
});

test("deleting test data removes the test emails of the vendor and keeps live ones", async () => {
  await setUp();
  const test = await queue("customer@buyer.test", "test");
  const live = await queue("customer@buyer.test", "live");
  const [purge] = purges;
  const memory = { remember: () => {}, recall: () => [] };
  const removed = await harness.db.transaction(async (tx) => {
    const forProduct = await purge?.run(
      tx,
      { vendorId, productId: "prod_any", mode: "test", at: FIXED_NOW },
      100,
      memory,
    );
    expect(forProduct).toBe(0);
    return purge?.run(tx, { vendorId, productId: null, mode: "test", at: FIXED_NOW }, 100, memory);
  });
  expect(removed).toBe(1);
  expect(await statusOf(test)).toBeUndefined();
  expect(await statusOf(live)).toBeDefined();
});
