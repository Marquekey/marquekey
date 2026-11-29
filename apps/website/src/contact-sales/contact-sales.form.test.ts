import { describe, expect, test } from "bun:test";
import {
  buildHubSpotBody,
  type FormInput,
  fillTemplate,
  hashRequest,
  hubspotForm,
  interestOfPlan,
  openingSelection,
  submitLead,
  validateForm,
} from "./contact-sales.form.ts";

const context = {
  sourcePath: "/es/sponsors",
  sourceAction: "sponsors-support",
  pageUri: "https://marquekey.com/es/sponsors#contact-sales",
  pageName: "Sponsors · marquekey",
};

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

  test("goes at the end of the message when chosen", () => {
    const body = buildHubSpotBody({ ...filled, plan: "cloud-starter" }, context);
    expect(body.fields.find((field) => field.name === "message")?.value).toContain("Plan: cloud-starter\n");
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

describe("the HubSpot body", () => {
  test("sends only the standard contact fields and the rest as lines at the end of the message", () => {
    expect(buildHubSpotBody(filled, context)).toEqual({
      fields: [
        { objectTypeId: "0-1", name: "firstname", value: "Jane" },
        { objectTypeId: "0-1", name: "lastname", value: "Doe" },
        { objectTypeId: "0-1", name: "email", value: "jane@acme.com" },
        { objectTypeId: "0-1", name: "company", value: "Acme" },
        {
          objectTypeId: "0-1",
          name: "message",
          value:
            "  We need SSO.\n\nInterest: self-hosted-enterprise\nTeam size: 51-200\nSource path: /es/sponsors\nSource action: sponsors-support\nProduct: Marquekey",
        },
      ],
      context: { pageUri: context.pageUri, pageName: context.pageName },
    });
  });

  test("adds the scale, leaves out a missing action and caps the path", () => {
    const body = buildHubSpotBody(
      { ...filled, scale: "2-5" },
      { ...context, sourcePath: `/${"a".repeat(300)}`, sourceAction: null },
    );
    const message = body.fields.find((field) => field.name === "message")?.value ?? "";
    expect(message).toContain("Products to license: 2-5\n");
    expect(message).not.toContain("Source action");
    expect(message).toContain(`Source path: /${"a".repeat(254)}\n`);
  });
});

describe("sending", () => {
  const destination = { portalId: "12345678", formId: "a1b2-c3" };
  const body = buildHubSpotBody(filled, context);
  const answer = (response: Response | Error, honeypot = "", form: typeof destination | null = destination) => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (response instanceof Error) {
        throw response;
      }
      return response;
    }) as typeof fetch;
    return { calls, outcome: submitLead(fetchImpl, form, body, honeypot) };
  };

  test("posts the JSON to the HubSpot form without cookies and a 2xx is success", async () => {
    const { calls, outcome } = answer(Response.json({ inlineMessage: "Thanks" }, { status: 200 }));
    expect(await outcome).toEqual({ kind: "ok" });
    expect(calls[0]?.url).toBe("https://api.hsforms.com/submissions/v3/integration/submit/12345678/a1b2-c3");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("omit");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(body);
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("a filled honeypot pretends success and sends nothing", async () => {
    const { calls, outcome } = answer(new Response("", { status: 200 }), "bot");
    expect(await outcome).toEqual({ kind: "ok" });
    expect(calls).toHaveLength(0);
  });

  test("without the form ids it sends nothing and fails", async () => {
    expect(hubspotForm("", "a1b2-c3")).toBeNull();
    expect(hubspotForm("12345678", undefined)).toBeNull();
    expect(hubspotForm(" 12345678 ", "a1b2-c3")).toEqual(destination);
    const { calls, outcome } = answer(new Response("", { status: 200 }), "", null);
    expect(await outcome).toEqual({ kind: "down" });
    expect(calls).toHaveLength(0);
  });

  test("any other status, a network error and a timeout are the generic error", async () => {
    for (const response of [
      Response.json({ status: "error", message: "The request is not valid" }, { status: 400 }),
      new Response("", { status: 404 }),
      new Response("", { status: 429 }),
      new Response("", { status: 500 }),
      new TypeError("offline"),
      new DOMException("timed out", "TimeoutError"),
    ]) {
      expect(await answer(response).outcome).toEqual({ kind: "down" });
    }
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
