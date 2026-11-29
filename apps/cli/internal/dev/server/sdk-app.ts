import { createInterface } from "node:readline";
import { type License, Marquekey, type SdkWarning } from "../../../../../packages/sdk-ts/src/index.dev-root.ts";
import { licenseScreenHandler } from "../../../../../packages/sdk-ts/src/ui/handler.ts";

interface Command {
  op: "load" | "activate" | "refresh" | "deactivate" | "ui";
  name: string;
  key?: string;
  method?: string;
  fields?: Record<string, string>;
  options?: { product: string; publicKey: string; devPublicKey: string; server: string };
}

const licenses = new Map<string, License>();
const warnings: SdkWarning[] = [];
let page: { status: number; disposition: string | null; body: string } | null = null;

function snapshot(license: License | undefined) {
  return {
    state: license?.state ?? null,
    serverStatus: license?.serverStatus ?? null,
    sso: license?.has("sso") ?? false,
    seats: license?.limit("seats") ?? 0,
    warnings: warnings.map((warning) => warning.code),
    instance: license?.instance.id ?? null,
    page,
  };
}

async function run(command: Command): Promise<License | undefined> {
  if (command.op === "load" && command.options !== undefined) {
    const license = await Marquekey.load({
      ...command.options,
      storage: Marquekey.memoryStorage(),
      autoRefresh: false,
      onWarning: (warning) => warnings.push(warning),
    });
    licenses.set(command.name, license);
    return license;
  }
  const license = licenses.get(command.name);
  if (command.op === "activate") {
    await license?.activate(command.key ?? "");
  } else if (command.op === "refresh") {
    await license?.refresh();
  } else if (command.op === "deactivate") {
    await license?.deactivate();
  } else if (command.op === "ui" && license !== undefined) {
    const origin = "http://app.local";
    const form = new FormData();
    for (const [name, value] of Object.entries(command.fields ?? {})) {
      form.set(name, value);
    }
    const handler = licenseScreenHandler(license, { authorize: () => true, brand: { name: "Acme" } });
    const reply = await handler(
      command.method === "POST"
        ? new Request(`${origin}/license`, {
            method: "POST",
            body: form,
            headers: { Origin: origin, "Accept-Language": "es" },
          })
        : new Request(`${origin}/license`, { headers: { "Accept-Language": "es" } }),
    );
    page = { status: reply.status, disposition: reply.headers.get("content-disposition"), body: await reply.text() };
  }
  return license;
}

for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line) as Command;
  const answer = await run(command).then(
    (license) => ({ ...snapshot(license), error: null }),
    (error: { code?: string; status?: number }) => ({
      ...snapshot(licenses.get(command.name)),
      error: { code: error.code ?? String(error), status: error.status ?? null },
    }),
  );
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
