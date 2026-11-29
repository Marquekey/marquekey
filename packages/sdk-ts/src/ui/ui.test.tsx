import { describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarquekeyError } from "../errors.ts";
import { type GuardState, licenseIn, STATES, UPGRADE_URL } from "../guard-states.ts";
import { brandedMessage } from "../messages/index.ts";
import { memoryStorage } from "../storage.ts";
import { brandingOf, LICENSE_KEY } from "../testing/fixtures.ts";
import { failureOf, useSdkHarness } from "../testing/harness.ts";
import type { License, LicenseDetails } from "../types.ts";
import { perform } from "./actions.ts";
import { LicenseScreen, licenseScreenHandler } from "./index.ts";
import { screenOf } from "./model.ts";
import { toReact } from "./react-tree.ts";
import { viewOf } from "./view.ts";

const sdk = useSdkHarness();

function reactHtml(screen: ReturnType<typeof screenOf>): string {
  return renderToStaticMarkup(
    createElement(Fragment, null, ...viewOf(screen, false).map((node, index) => toReact(node, () => undefined, index))),
  );
}
const ORIGIN = "https://app.acme.test";
const URL_OF_SCREEN = `${ORIGIN}/admin/license`;
const allow = () => true;

async function screenIn(state: GuardState, texts = {}, name = "Acme") {
  sdk.server.branding = brandingOf(texts, name);
  return licenseIn(sdk, state, { upgradeUrl: UPGRADE_URL });
}

function get(language?: string): Request {
  return new Request(URL_OF_SCREEN, { headers: language === undefined ? {} : { "Accept-Language": language } });
}

function post(fields: Record<string, string | File>, headers: Record<string, string> = {}): Request {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    body.set(name, value);
  }
  return new Request(URL_OF_SCREEN, { method: "POST", body, headers: { Origin: ORIGIN, ...headers } });
}

describe("licenseScreenHandler requires authorize (02 5.16)", () => {
  test("without authorize, or with something that is not a function, it does not start", async () => {
    const license = await screenIn("valid");
    for (const options of [{}, { authorize: true }, undefined]) {
      const failure = await failureOf(async () => licenseScreenHandler(license, options as never));
      expect(failure.code).toBe("ui_authorize_required");
    }
  });

  test("a refusal answers 403 in the browser language and never reaches the license", async () => {
    const license = await screenIn("unlicensed");
    const handler = licenseScreenHandler(license, { authorize: () => false });
    const denied = await handler(get("es-MX,es;q=0.9"));
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe("No tienes acceso a esta página.");
    const attempt = await handler(post({ intent: "activate", key: LICENSE_KEY }));
    expect(attempt.status).toBe(403);
    expect(license.state).toBe("unlicensed");
  });

  test("authorize receives the request and may be async", async () => {
    const license = await screenIn("valid");
    const seen: string[] = [];
    const handler = licenseScreenHandler(license, {
      authorize: async (request) => {
        seen.push(request.method);
        return request.headers.get("cookie") === "admin=1";
      },
    });
    expect((await handler(get())).status).toBe(403);
    expect((await handler(new Request(URL_OF_SCREEN, { headers: { cookie: "admin=1" } }))).status).toBe(200);
    expect(seen).toEqual(["GET", "GET"]);
  });
});

describe("the page in each state is whitelabel (02 5.16; PRODUCT principle 7)", () => {
  for (const state of STATES) {
    test(`${state}: never says Marquekey, in any language, with or without a vendor`, async () => {
      const license = await screenIn(state);
      for (const language of ["en", "es", "pt-BR"]) {
        const handler = licenseScreenHandler(license, { authorize: allow });
        const html = await (await handler(get(language))).text();
        expect(html).not.toMatch(/marquekey/i);
        expect(html).toContain("<main");
      }
      const bare = licenseScreenHandler(license, { authorize: allow, brand: { name: "Bare" } });
      expect(await (await bare(get())).text()).not.toMatch(/marquekey/i);
    });
  }

  test("valid: shows the status, plan, dates, features and limits of this instance", async () => {
    const license = await screenIn("valid");
    const html = await (await licenseScreenHandler(license, { authorize: allow })(get())).text();
    expect(html).toContain('lang="en"');
    expect(html).toContain("Active");
    expect(html).toContain("This copy is licensed.");
    expect(html).toContain("plan_01JB7P9Z3D");
    expect(html).toContain("<li>sso</li>");
    expect(html).toContain("<li>seats: 25</li>");
    expect(html).toContain(license.instance.id);
    expect(html).toContain("Acme");
  });

  test("grace and expired say the dates; unlicensed asks for the key with the form open", async () => {
    const grace = await (await licenseScreenHandler(await screenIn("grace"), { authorize: allow })(get())).text();
    expect(grace).toMatch(/Your license expired on .+ and keeps working until /);
    const expired = await (await licenseScreenHandler(await screenIn("expired"), { authorize: allow })(get())).text();
    expect(expired).toContain("Expired");
    const unlicensed = await (
      await licenseScreenHandler(await screenIn("unlicensed"), { authorize: allow })(get())
    ).text();
    expect(unlicensed).toContain("This copy has no license. Paste your license key to activate it.");
    expect(unlicensed).toContain("<details open><summary>Activate a license key</summary>");
    expect(unlicensed).not.toContain("Deactivate this installation");
  });

  test("paused offers to use this copy and confirms the takeover", async () => {
    const license = await screenIn("paused");
    const handler = licenseScreenHandler(license, { authorize: allow });
    expect(await (await handler(get())).text()).toContain("Use it here");
    const answer = await handler(post({ intent: "takeover" }));
    expect(await answer.text()).toContain("This copy is now the active one.");
    expect(license.state).toBe("valid");
  });

  test("the vendor texts of License.branding replace the defaults", async () => {
    const license = await screenIn("expired", { "sdk.expired": "Acme ended your plan on {date}. Buy a new one." });
    const html = await (await licenseScreenHandler(license, { authorize: allow })(get())).text();
    expect(html).toMatch(/Acme ended your plan on [A-Z][a-z]{2} \d+, \d{4}\. Buy a new one\./);
    expect(brandedMessage("sdk.expired", { texts: license.branding?.texts })).toContain("Acme ended");
  });

  test("the language is the browser one, then the options, then the vendor locale", async () => {
    const license = await screenIn("valid");
    const handler = licenseScreenHandler(license, { authorize: allow });
    expect(await (await handler(get("pt-BR,pt;q=0.9,en;q=0.5"))).text()).toContain("Esta cópia tem licença.");
    expect(await (await handler(get("fr, es;q=0.8"))).text()).toContain("Esta copia tiene licencia.");
    expect(await (await handler(get("fr"))).text()).toContain("This copy is licensed.");
    const forced = licenseScreenHandler(license, { authorize: allow, locale: "es" });
    expect(await (await forced(get("en"))).text()).toContain('lang="es"');
  });

  test("the brand of the config wins, is escaped and only accepts safe values", async () => {
    const license = await screenIn("valid");
    const handler = licenseScreenHandler(license, {
      authorize: allow,
      brand: { name: '<script>alert("x")</script>', logoUrl: "javascript:alert(1)", accent: "red;}body{display:none" },
      links: { portalUrl: "https://portal.acme.test/", supportUrl: "javascript:alert(1)" },
    });
    const html = await (await handler(get())).text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("body{display:none");
    expect(html).toContain('href="https://portal.acme.test/"');
    expect(html).toContain("Manage licenses");
    const branded = licenseScreenHandler(license, {
      authorize: allow,
      brand: { logoUrl: "https://acme.test/logo.svg", accent: "#112233" },
    });
    const page = await (await branded(get())).text();
    expect(page).toContain('src="https://acme.test/logo.svg"');
    expect(page).toContain("--lic-accent:#112233");
  });

  test("a hostile language or color never reaches the HTML, in the page or in React", async () => {
    const license = await screenIn("valid");
    const hostile = 'en"><script>alert(1)</script>';
    const attack = "red;}</style><script>alert(1)</script>";
    const handler = licenseScreenHandler(license, {
      authorize: allow,
      locale: hostile,
      brand: { accent: attack, logoUrl: `https://acme.test/"><script>` },
    });
    const html = await (await handler(get(hostile))).text();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("</style><script");
    expect(html).toContain('<html lang="en">');
    const header = await (await licenseScreenHandler(license, { authorize: allow })(get(hostile))).text();
    expect(header).toContain('<html lang="en">');
    expect(header).not.toContain("<script>");
    const screen = screenOf(license, { locale: hostile, brand: { accent: attack } }, null, null);
    const react = reactHtml(screen);
    expect(react).not.toContain("<script>");
    expect(react).not.toContain(attack);
    expect(screen.locale).toBe("en");
    expect(screen.light.accent).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test("the response is not cacheable and brings a strict content policy", async () => {
    const response = await licenseScreenHandler(await screenIn("valid"), { authorize: allow })(get());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("content-type")).toStartWith("text/html");
  });
});

describe("the actions of the page (02 5.16)", () => {
  test("activate: a wrong key says why without codes; the right one activates", async () => {
    const license = await screenIn("unlicensed");
    const handler = licenseScreenHandler(license, { authorize: allow });
    const empty = await (await handler(post({ intent: "activate", key: " " }))).text();
    expect(empty).toContain("Paste your license key first.");
    const wrong = await (await handler(post({ intent: "activate", key: "mk_lic_test_wrong" }))).text();
    expect(wrong).toContain('role="alert"');
    expect(wrong).not.toMatch(/invalid_license_key|marquekey/i);
    expect(license.state).toBe("unlicensed");
    const right = await (await handler(post({ intent: "activate", key: LICENSE_KEY }))).text();
    expect(right).toContain("License activated.");
    expect(right).toContain('role="status"');
    expect(license.state).toBe("valid");
  });

  test("deactivate returns the copy to not activated", async () => {
    const license = await screenIn("valid");
    const handler = licenseScreenHandler(license, { authorize: allow });
    const html = await (await handler(post({ intent: "deactivate" }))).text();
    expect(html).toContain("This copy is no longer activated.");
    expect(license.state).toBe("unlicensed");
  });

  test("offline: the request is a download and the response installs from the textarea or from a file", async () => {
    const license = await screenIn("unlicensed");
    const handler = licenseScreenHandler(license, { authorize: allow });
    const missingKey = await (await handler(post({ intent: "request", kind: "activation" }))).text();
    expect(missingKey).toContain("Paste your license key first.");
    const request = await handler(post({ intent: "request", kind: "activation", key: LICENSE_KEY }));
    expect(request.headers.get("content-disposition")).toBe('attachment; filename="license-request.txt"');
    const text = await request.text();
    expect(text.split(".")).toHaveLength(3);

    const response = await sdk.server.answerOffline(text);
    const empty = await (await handler(post({ intent: "install", bundle: "" }))).text();
    expect(empty).toContain("Paste the response or choose its file first.");
    const bad = await (await handler(post({ intent: "install", bundle: "garbage" }))).text();
    expect(bad).toContain('role="alert"');
    expect(license.state).toBe("unlicensed");
    const installed = await handler(post({ intent: "install", file: new File([response], "response.txt") }));
    expect(await installed.text()).toContain("License installed.");
    expect(license.state).toBe("valid");

    const renewal = await handler(post({ intent: "request", kind: "refresh" }));
    expect(renewal.status).toBe(200);
    expect(renewal.headers.get("content-disposition")).toContain("attachment");
    const unknown = await (await handler(post({ intent: "request", kind: "nope" }))).text();
    expect(unknown).toContain("That did not work.");
  });

  test("License server: the address saved on the screen is where the key activates (02 5.16; 01 5.12)", async () => {
    const storage = memoryStorage();
    const license = await sdk.load({ storage, server: "https://licenses.unreachable.test" });
    const handler = licenseScreenHandler(license, { authorize: allow });
    const page = await (await handler(get())).text();
    expect(page).toContain("<summary>License server</summary>");
    expect(page).toContain('name="server"');
    expect(page).toContain('<input type="hidden" name="intent" value="server">');
    const bad = await (await handler(post({ intent: "server", server: "licenses.reseller.test" }))).text();
    expect(bad).toContain("Enter the full address your provider gave you");
    expect((await sdk.saved(storage)).server).toBeUndefined();
    const saved = await (await handler(post({ intent: "server", server: `${sdk.server.url}/` }))).text();
    expect(saved).toContain("License server saved.");
    expect((await sdk.saved(storage)).server).toBe(sdk.server.url);
    const activated = await (await handler(post({ intent: "activate", key: LICENSE_KEY }))).text();
    expect(activated).toContain("License activated.");
    expect(license.state).toBe("valid");
    await handler(post({ intent: "server", server: " " }));
    expect((await sdk.saved(storage)).server).toBeUndefined();
    const spanish = await (await handler(get("es"))).text();
    expect(spanish).toContain("<summary>Servidor de licencias</summary>");
  });

  test("a POST from another origin, without an intent or too big is refused", async () => {
    const license = await screenIn("valid");
    const handler = licenseScreenHandler(license, { authorize: allow });
    expect((await handler(post({ intent: "deactivate" }, { Origin: "https://evil.test" }))).status).toBe(403);
    expect(
      (await handler(post({ intent: "deactivate" }, { "Sec-Fetch-Site": "cross-site", Origin: "null" }))).status,
    ).toBe(403);
    expect(license.state).toBe("valid");
    expect((await handler(post({ intent: "wipe" }))).status).toBe(400);
    expect((await handler(post({ intent: "deactivate" }, { "Content-Length": "9999999" }))).status).toBe(413);
    expect((await handler(new Request(URL_OF_SCREEN, { method: "DELETE" }))).status).toBe(405);
  });

  test("a chunked body over the cap answers 413 without content-length and a small chunked body still works", async () => {
    const license = await screenIn("valid");
    const handler = licenseScreenHandler(license, { authorize: allow });
    const chunked = (bytes: number, chunks: number): Request => {
      const boundary = "----x";
      const head = new TextEncoder().encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="intent"\r\n\r\nwipe\r\n--${boundary}\r\nContent-Disposition: form-data; name="pad"\r\n\r\n`,
      );
      const pad = new Uint8Array(bytes);
      const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
      const parts = [head, ...Array.from({ length: chunks }, () => pad), tail];
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = parts.shift();
          if (next === undefined) {
            controller.close();
          } else {
            controller.enqueue(next);
          }
        },
      });
      return new Request(URL_OF_SCREEN, {
        method: "POST",
        body,
        duplex: "half",
        headers: { Origin: ORIGIN, "Content-Type": `multipart/form-data; boundary=${boundary}` },
      } as RequestInit);
    };
    const big = chunked(256 * 1024, 6);
    expect(big.headers.get("content-length")).toBeNull();
    expect((await handler(big)).status).toBe(413);
    expect((await handler(chunked(10, 2))).status).toBe(400);
  });

  test("a license getter is read on every request", async () => {
    let current = await screenIn("valid");
    const handler = licenseScreenHandler(() => current, { authorize: allow });
    expect(await (await handler(get())).text()).toContain("This copy is licensed.");
    current = await licenseIn(sdk, "unlicensed");
    expect(await (await handler(get())).text()).toContain("Not activated");
  });
});

describe("<LicenseScreen> (02 5.16)", () => {
  test("without authorize it does not render", async () => {
    const license = await screenIn("valid");
    const render = () => renderToStaticMarkup(<LicenseScreen license={license} authorize={undefined as never} />);
    expect(render).toThrow();
    try {
      render();
    } catch (error) {
      expect((error as { code: string }).code).toBe("ui_authorize_required");
    }
  });

  test("renders nothing until authorize answers", async () => {
    const license = await screenIn("valid");
    expect(renderToStaticMarkup(<LicenseScreen license={license} authorize={allow} />)).toBe("");
  });

  test("the same view as the page: React elements carry the same text, forms and no vendor-free leaks", async () => {
    for (const state of STATES) {
      const license = await screenIn(state);
      const screen = screenOf(license, {}, null, null);
      const html = reactHtml(screen);
      expect(html).not.toMatch(/marquekey/i);
      expect(html).toContain(screen.labels.states[state]);
      expect(html).toContain('name="intent"');
      expect(html).toContain("<form");
    }
  });
});

describe("the texts of a floating license (07 5.8; 02 5.16)", () => {
  const EXPIRED_AT = "2027-03-01T10:00:00.000Z";

  function floating(overrides: Partial<License>): License {
    const details: LicenseDetails = {
      licenseId: "lic_01JC0B8Y2N4X8Z3D5F6G7H8J9K",
      plan: "team",
      features: [],
      limits: {},
      issuedAt: "2027-03-01T09:00:00.000Z",
      expiresAt: EXPIRED_AT,
      graceUntil: EXPIRED_AT,
      contractEndsAt: null,
      term: { kind: "fixed" },
      customer: null,
      mode: "test",
    };
    const base = {
      state: "expired",
      reason: "license_expired",
      serverStatus: "active",
      serverReason: null,
      branding: null,
      details,
      instance: { id: "jkt", epoch: 0, activationId: null },
      has: () => false,
      upgradeUrl: () => UPGRADE_URL,
    };
    return { ...base, ...overrides } as unknown as License;
  }

  test("a lease that ended without renewal asks for the network, in each language", () => {
    const options = { links: { storeUrl: UPGRADE_URL } };
    expect(screenOf(floating({}), { ...options, locale: "en" }, null, null).message).toBe(
      "The floating seat of this copy ended on Mar 1, 2027 because it could not be renewed. Connect to the network to take a seat again.",
    );
    expect(screenOf(floating({}), { ...options, locale: "es" }, null, null).message).toContain(
      "Conéctate a la red para tomar un puesto de nuevo.",
    );
    expect(screenOf(floating({}), { ...options, locale: "pt-BR" }, null, null).message).toContain(
      "Conecte-se à rede para pegar uma vaga de novo.",
    );
  });

  test("the vendor text for expired wins over the text of an ended seat", () => {
    const branding = brandingOf({ "sdk.expired": "Acme ended your plan on {date}. Buy a new one." });
    const message = screenOf(floating({ branding } as unknown as Partial<License>), {}, null, null).message;
    expect(message).toBe("Acme ended your plan on Mar 1, 2027. Buy a new one.");
  });

  test("a full pool says every seat is in use and where to get more, and a document with grace keeps the usual text", () => {
    const full = floating({ state: "unlicensed", details: null, serverReason: "pool_exhausted" });
    expect(screenOf(full, {}, null, null).message).toBe(
      `Every seat of this floating license is in use. Close the app on another computer and try again, or get more seats at ${UPGRADE_URL}.`,
    );
    const withGrace = floating({});
    const graced = { ...withGrace.details, graceUntil: "2027-03-08T10:00:00.000Z" } as LicenseDetails;
    expect(screenOf({ ...withGrace, details: graced } as License, {}, null, null).message).toContain(
      "Activate a new license key",
    );
    expect(screenOf(floating({ state: "valid", serverReason: "pool_exhausted" }), {}, null, null).message).toBe(
      "This copy is licensed.",
    );
  });

  test("an activation refused by a full pool shows the same text", async () => {
    const refusal = new MarquekeyError("pool_exhausted", { message: "", nextStep: "", docUrl: "", status: 409 });
    const license = floating({ state: "unlicensed", details: null, activate: () => Promise.reject(refusal) });
    const form = new FormData();
    form.set("key", LICENSE_KEY);
    const screen = screenOf(license, { locale: "es" }, null, null);
    const outcome = await perform(license, "activate", form, screen);
    expect(outcome.notice).toEqual({
      tone: "bad",
      text: `Todos los puestos de esta licencia flotante están en uso. Cierra la aplicación en otro equipo e inténtalo de nuevo, o consigue más puestos en ${UPGRADE_URL}.`,
    });
  });
});
