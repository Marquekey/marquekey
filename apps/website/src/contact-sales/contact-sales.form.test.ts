import { describe, expect, test } from "bun:test";
import {
  buildLeadBody,
  CONTACT_SALES_ENDPOINT,
  type FormInput,
  fillTemplate,
  hashRequest,
  interestOfPlan,
  openingSelection,
  submitLead,
  validateForm,
} from "./contact-sales.form.ts";

const filled: FormInput = {
  plan: "",
  interest: "self-hosted-enterprise",
  firstName: " Jane ",
  lastName: "Doe",
  email: "jane@acme.com",
  company: "Acme",
  teamSize: "51-200",
  scale: "",
  message: "  We need SSO.\n",
};

describe("validation before sending", () => {
  test("a filled form has no errors and the scale is optional", () => {
    expect(validateForm(filled)).toEqual({});
  });

  test("every required field, choice, limit and the work email are checked", () => {
    const errors = validateForm({
      plan: "platinum",
      interest: "reseller",
      firstName: "  ",
      lastName: "x".repeat(121),
      email: "jane@",
      company: "",
      teamSize: "",
      scale: "100",
      message: "",
    });
    expect(errors).toEqual({
      plan: "choose",
      interest: "choose",
      firstName: "required",
      lastName: "tooLong",
      email: "email",
      company: "required",
      teamSize: "required",
      scale: "choose",
      message: "required",
    });
    expect(validateForm({ ...filled, email: "jane@Gmail.com" }).email).toBe("workEmail");
    expect(validateForm({ ...filled, message: "m".repeat(5001) }).message).toBe("tooLong");
    expect(validateForm({ ...filled, company: "c".repeat(255) })).toEqual({});
  });
});

describe("the plan", () => {
  test("is optional, taken from the closed list and gives the interest of the plan", () => {
    expect(validateForm({ ...filled, plan: "team" })).toEqual({});
    expect(validateForm({ ...filled, plan: "nope" }).plan).toBe("choose");
    expect(interestOfPlan("business")).toBe("self-hosted-enterprise");
    expect(interestOfPlan("cloud-scale")).toBe("cloud");
    expect(interestOfPlan("custom")).toBe("self-hosted-enterprise");
    expect(interestOfPlan("cloud-enterprise")).toBe("cloud");
    expect(interestOfPlan("not-sure")).toBeNull();
    expect(interestOfPlan("nope")).toBeNull();
  });

  test("goes in the body when chosen", () => {
    const body = buildLeadBody(
      { ...filled, plan: "cloud-starter" },
      { sourcePath: "/pricing", sourceAction: null, turnstileToken: null, website: "" },
    );
    expect(body.plan).toBe("cloud-starter");
  });
});

describe("opening the dialog", () => {
  test("starts from what the button says and never keeps the previous plan or interest", () => {
    expect(openingSelection("cloud-growth", null)).toEqual({ plan: "cloud-growth", interest: "cloud" });
    expect(openingSelection("not-sure", null)).toEqual({ plan: "not-sure", interest: "" });
    expect(openingSelection("custom", null)).toEqual({ plan: "custom", interest: "self-hosted-enterprise" });
    expect(openingSelection(null, "cloud")).toEqual({ plan: "", interest: "cloud" });
    expect(openingSelection(null, null)).toEqual({ plan: "", interest: "" });
    expect(openingSelection("platinum", "reseller")).toEqual({ plan: "", interest: "" });
  });
});

describe("the request body", () => {
  test("trims the fields, keeps the message as written and leaves out empty optionals", () => {
    const body = buildLeadBody(filled, {
      sourcePath: "/es/sponsors",
      sourceAction: "sponsors-support",
      turnstileToken: "token",
      website: "",
    });
    expect(body).toEqual({
      interest: "self-hosted-enterprise",
      firstName: "Jane",
      lastName: "Doe",
      email: "jane@acme.com",
      company: "Acme",
      teamSize: "51-200",
      message: "  We need SSO.\n",
      sourcePath: "/es/sponsors",
      sourceAction: "sponsors-support",
      turnstileToken: "token",
      website: "",
    });
  });

  test("without a token or an action they are not sent, and the path is capped", () => {
    const body = buildLeadBody(
      { ...filled, scale: "2-5" },
      { sourcePath: `/${"a".repeat(300)}`, sourceAction: null, turnstileToken: null, website: "bot" },
    );
    expect(body.scale).toBe("2-5");
    expect(body.sourceAction).toBeUndefined();
    expect(body.turnstileToken).toBeUndefined();
    expect(body.sourcePath).toHaveLength(255);
    expect(body.website).toBe("bot");
  });
});

describe("reading the answer", () => {
  const answer = (response: Response | Error) => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (response instanceof Error) {
        throw response;
      }
      return response;
    }) as typeof fetch;
    return { calls, outcome: submitLead(fetchImpl, { firstName: "Jane" }) };
  };

  test("posts JSON to the same origin without cookies", async () => {
    const { calls, outcome } = answer(Response.json({ received: true }, { status: 202 }));
    expect(await outcome).toEqual({ kind: "ok" });
    expect(calls[0]?.url).toBe(CONTACT_SALES_ENDPOINT);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("omit");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
    expect(calls[0]?.init?.body).toBe('{"firstName":"Jane"}');
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("a 422 marks the fields in form order, and Turnstile wins over the fields", async () => {
    const fields = Response.json({ errors: { email: "x", firstName: "y", sourceAction: "z" } }, { status: 422 });
    expect(await answer(fields).outcome).toEqual({ kind: "invalid", fields: ["firstName", "email"] });
    const robot = Response.json({ errors: { turnstileToken: "x", email: "y" } }, { status: 422 });
    expect(await answer(robot).outcome).toEqual({ kind: "turnstile" });
  });

  test("a 422 with no form field, a 502, a 500, a broken body and a network error all mean down", async () => {
    for (const response of [
      Response.json({ errors: { website: "x" } }, { status: 422 }),
      new Response("not json", { status: 422 }),
      Response.json({ error: "delivery_failed" }, { status: 502 }),
      new Response("", { status: 500 }),
      new TypeError("offline"),
      new DOMException("timed out", "TimeoutError"),
    ]) {
      expect(await answer(response).outcome).toEqual({ kind: "down" });
    }
  });

  test("a 429 asks to wait", async () => {
    expect(await answer(Response.json({ error: "rate_limited" }, { status: 429 })).outcome).toEqual({
      kind: "rateLimited",
    });
  });
});

describe("the URL hash", () => {
  test("opens the dialog and preselects a valid interest only", () => {
    expect(hashRequest("#contact-sales")).toEqual({ interest: null, plan: null, sourceAction: "link" });
    expect(hashRequest("#contact-sales=cloud")).toEqual({ interest: "cloud", plan: null, sourceAction: "link" });
    expect(hashRequest("#contact-sales=self-hosted-enterprise&from=app-enterprise-lock")).toEqual({
      interest: "self-hosted-enterprise",
      plan: null,
      sourceAction: "app-enterprise-lock",
    });
    expect(hashRequest("#contact-sales=reseller&from=Bad%20Value")).toEqual({
      interest: null,
      plan: null,
      sourceAction: "link",
    });
    expect(hashRequest(`#contact-sales=cloud&from=${"a".repeat(65)}`)).toEqual({
      interest: "cloud",
      plan: null,
      sourceAction: "link",
    });
    expect(hashRequest("#contact-sales=%E0")).toEqual({ interest: null, plan: null, sourceAction: "link" });
    expect(hashRequest("#contact-sales&plan=cloud-growth&from=pricing-cloud-growth")).toEqual({
      interest: null,
      plan: "cloud-growth",
      sourceAction: "pricing-cloud-growth",
    });
    expect(hashRequest("#contact-sales&plan=platinum")).toEqual({ interest: null, plan: null, sourceAction: "link" });
    expect(hashRequest("#pricing")).toBeNull();
    expect(hashRequest("")).toBeNull();
  });
});

test("templates fill their placeholders", () => {
  expect(fillTemplate("Thanks, {firstName}. Reply to {email}.", { firstName: "Jane", email: "j@acme.com" })).toBe(
    "Thanks, Jane. Reply to j@acme.com.",
  );
  expect(fillTemplate("Use at most {max} characters.", { max: 120 })).toBe("Use at most 120 characters.");
});
