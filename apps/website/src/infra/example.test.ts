import { expect, test } from "bun:test";
import { BASE64URL_32_BYTES, ID } from "../../../../packages/format/src/grammar.ts";
import { type BuilderState, FINAL_STATE, licenseKey, payloadFor } from "../builder/builder.data.ts";
import { homeCopy } from "../home/home.copy.ts";
import { EXAMPLE } from "./example.ts";

const ISSUER_ID = /^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const LICENSE_KEY = /^mk_lic_(test|live)_[A-Za-z0-9_-]{43}$/;

function documents(decoded: string): Record<string, unknown>[] {
  return decoded
    .split("\n}\n")
    .map((part) =>
      JSON.parse(
        part.endsWith("}") ? part.replace(/\n\s*"alg"/, '"alg"') : `${part}\n}`.replace(/\n\s*"alg"/, '"alg"'),
      ),
    );
}

test("the format example uses ids with the grammar the format reads", () => {
  expect(BASE64URL_32_BYTES.test(EXAMPLE.rootKid)).toBe(true);
  expect(ISSUER_ID.test(EXAMPLE.issuer.live)).toBe(true);
  expect(ISSUER_ID.test(EXAMPLE.issuer.test)).toBe(true);
  expect(ID.test(EXAMPLE.product)).toBe(true);
  expect(ID.test(EXAMPLE.license)).toBe(true);
});

test("the decoded certificate and license of the home agree with each other and with the grammar", () => {
  for (const copy of Object.values(homeCopy)) {
    const [certHeader, certPayload] = documents(copy.format.decoded.certificate);
    const [leafHeader, leafPayload] = documents(copy.format.decoded.license);
    expect(BASE64URL_32_BYTES.test(String(certHeader?.["kid"]))).toBe(true);
    expect(certPayload?.["iss"]).toBe(certHeader?.["kid"]);
    expect(ISSUER_ID.test(String(certPayload?.["sub"]))).toBe(true);
    expect(leafHeader?.["kid"]).toBe(certPayload?.["sub"]);
    expect(leafPayload?.["iss"]).toBe(certPayload?.["sub"]);
    expect(leafPayload?.["aud"]).toBe(certPayload?.["aud"]);
    expect(Number(leafPayload?.["exp"]) - 1792627200).toBeLessThanOrEqual(Number(certPayload?.["mdl"]));
  }
});

test("every example license key has the shape the server issues", () => {
  for (const copy of Object.values(homeCopy)) {
    expect(`${copy.hero.keyPrefix}${copy.hero.keyGroups.join("")}`).toMatch(LICENSE_KEY);
    for (const row of copy.closing.keys) {
      for (const key of row) {
        expect(key).toMatch(LICENSE_KEY);
      }
    }
    for (const row of copy.hero.marquee) {
      for (const cell of row) {
        if (cell.startsWith("mk_lic_")) {
          expect(cell).toMatch(LICENSE_KEY);
        }
      }
    }
    expect(copy.hero.keySummary).toContain(`${copy.hero.keyPrefix}${copy.hero.keyGroups.join("")}`);
  }
});

test("the builder issues keys with the server shape and a certificate lifetime that covers every term", () => {
  const terms = ["monthly", "semiannual", "yearly", "perpetual", "trial"] as const;
  for (const mode of ["test", "live"] as const) {
    for (const term of terms) {
      const state: BuilderState = { ...FINAL_STATE, mode, term };
      expect(licenseKey(state)).toMatch(LICENSE_KEY);
      expect(licenseKey(state).startsWith(`mk_lic_${mode}_`)).toBe(true);
      const payload = payloadFor(state);
      expect(ISSUER_ID.test(String(payload["iss"]))).toBe(true);
      expect(Number(payload["exp"]) - Number(payload["iat"])).toBeLessThanOrEqual(EXAMPLE.issuerLifetime);
    }
  }
});

test("the agent answer counts activations against the instance limit of the example", () => {
  for (const copy of Object.values(homeCopy)) {
    expect(copy.hero.aiAnswer).toContain("3");
    expect(copy.hero.aiAnswer).not.toContain("25");
    expect(copy.hero.agent.summary).toContain("3");
    expect(copy.hero.agent.summary).not.toContain("25");
  }
});
