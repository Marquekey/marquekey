import { z } from "zod";
import type { Deps } from "../infra/context.ts";
import { dnsLimits, verifyDomainTxt } from "../infra/dns.ts";
import { instanceSetting } from "../infra/settings.ts";
import type { Dns01Publisher } from "./certificates.acme.ts";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const TXT_POLL_MS = 5000;

const RecordsSchema = z.object({
  success: z.boolean(),
  result: z.array(z.object({ id: z.string(), content: z.string() })),
});

type Dns01Deps = Pick<Deps, "db" | "outbound" | "dns" | "now">;

async function waitForTxt(deps: Dns01Deps, sleep: (ms: number) => Promise<void>, name: string, expected: string) {
  const waitSeconds = await instanceSetting(deps.db, "tls.issue.txtWaitSeconds");
  const deadline = deps.now().getTime() + waitSeconds * 1000;
  const limits = await dnsLimits(deps.db);
  for (;;) {
    const check = await verifyDomainTxt(deps.dns, name, name, expected, limits);
    if (check.verified) {
      return;
    }
    if (deps.now().getTime() >= deadline) {
      throw new Error(
        `the name servers of ${name} did not answer the TXT record in time (${check.reason ?? "unknown"})`,
      );
    }
    await sleep(TXT_POLL_MS);
  }
}

export function cloudflareDns01(
  deps: Dns01Deps,
  sleep: (ms: number) => Promise<void>,
  credentials: { token: string; zoneId: string },
): Dns01Publisher {
  const records = `${CLOUDFLARE_API}/zones/${credentials.zoneId}/dns_records`;
  const call = async (url: string, init: { method: string; body?: string } = { method: "GET" }) => {
    const response = await deps.outbound.fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${credentials.token}`, "content-type": "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Cloudflare answered ${response.status} to ${init.method} ${new URL(url).pathname}`);
    }
    return response;
  };
  const listTxt = async (name: string) =>
    RecordsSchema.parse(await (await call(`${records}?type=TXT&name=${encodeURIComponent(name)}`)).json()).result;
  return {
    async publishTxt(name, value) {
      if (!(await listTxt(name)).some((record) => record.content === value)) {
        await call(records, { method: "POST", body: JSON.stringify({ type: "TXT", name, content: value, ttl: 60 }) });
      }
      await waitForTxt(deps, sleep, name, value);
    },
    async clearTxt(name) {
      for (const record of await listTxt(name)) {
        await call(`${records}/${record.id}`, { method: "DELETE" });
      }
    },
  };
}
