import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { instanceBackupDestinations, instanceRecoveryKeys } from "@marquekey/db/instance-backups";
import { instanceSettings } from "@marquekey/db/settings";
import { storageDestinations } from "@marquekey/db/storage-destinations";
import { generateX25519Identity } from "age-encryption";
import { eq } from "drizzle-orm";
import { runCommand } from "../admin.ts";
import { type AdminIo, discoverAdminCommands } from "../infra/admin.registry.ts";
import { ARTIFACT_DIRECTORY } from "../infra/deps.ts";
import { useHarness } from "../infra/testing.ts";
import { generateAgeIdentity } from "../instance-backups/instance-backups.age.ts";
import { readInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { TLS_ASK_SECRET } from "../internal/internal.service.ts";

const harness = useHarness("cloud_deploy");
const commands = await discoverAdminCommands();

function run(args: string[], stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const io: AdminIo = { out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => stdin };
  return runCommand(harness.deps, args, io, commands).then((code) => ({ code, out, err }));
}

test("cloud provision writes the edge settings, the edge secret, the recovery key and the offsite destination, and a second run changes nothing", async () => {
  const key = await generateAgeIdentity();
  const input = JSON.stringify({
    settings: {
      "cloud.vendorHostDomain": "vendors.example.com",
      "cloud.edge.allowedCidrs": ["172.16.0.0/12"],
      "security.trustedProxyHops": 1,
    },
    edgeSecret: "e".repeat(48),
    backups: {
      recoveryKey: key.identity,
      destination: {
        name: "offsite",
        config: { endpoint: "https://s3.other-provider.example.com", region: "eu-central-1", bucket: "mk-offsite" },
        secrets: { accessKeyId: "AKIAOFFSITE", secretAccessKey: "secret-offsite" },
      },
    },
    data: {
      destination: {
        name: "data",
        config: { endpoint: "http://bucket:9000", region: "us-east-1", bucket: "mk-cloud", folder: "data" },
        secrets: { accessKeyId: "AKIADATA", secretAccessKey: "secret-data" },
      },
    },
  });
  expect((await run(["cloud", "provision"], input)).code).toBe(0);
  expect((await run(["cloud", "provision"], input)).code).toBe(0);

  const [domain] = await harness.db
    .select()
    .from(instanceSettings)
    .where(eq(instanceSettings.key, "cloud.vendorHostDomain"));
  expect(domain?.value).toBe("vendors.example.com");
  const keys = await harness.db.select().from(instanceRecoveryKeys);
  expect(keys.filter((row) => row.status === "active").map((row) => row.recipient)).toEqual([key.recipient]);
  expect(keys.length).toBe(1);
  const destinations = await harness.db.select().from(storageDestinations);
  expect(destinations.map((row) => row.name).sort()).toEqual(["data", "offsite"]);
  const data = destinations.find((row) => row.name === "data");
  const [holder] = await harness.db
    .select()
    .from(instanceSettings)
    .where(eq(instanceSettings.key, "cloud.data.destinationId"));
  expect(holder?.value).toBe(data?.id);
  expect(JSON.stringify(destinations)).not.toContain("secret-data");
  expect(JSON.stringify(destinations)).not.toContain("secret-offsite");
  const chosen = await harness.db.select().from(instanceBackupDestinations);
  expect(chosen.map((row) => row.storageDestinationId)).toEqual([
    destinations.find((row) => row.name === "offsite")?.id ?? "",
  ]);
  expect(await readInstanceSecret(harness.db, harness.deps, TLS_ASK_SECRET)).toBe("e".repeat(48));
});

test("cloud provision refuses settings outside the deployment list and a key file without a post-quantum identity", async () => {
  const outside = await run(["cloud", "provision"], JSON.stringify({ settings: { "backups.retentionCount": 3 } }));
  expect(outside.code).toBe(1);
  for (const recoveryKey of ["nothing", await generateX25519Identity()]) {
    const keyless = await run(
      ["cloud", "provision"],
      JSON.stringify({
        backups: {
          recoveryKey,
          destination: {
            name: "x",
            config: { bucket: "mk-offsite" },
            secrets: { accessKeyId: "a", secretAccessKey: "b" },
          },
        },
      }),
    );
    expect(keyless.code).toBe(1);
    expect(keyless.err.join("\n")).toContain("AGE-SECRET-KEY-PQ-1");
  }
});

test("cloud recovery-key generate prints an identity that the backup code accepts", async () => {
  const result = await run(["cloud", "recovery-key", "generate"]);
  expect(result.out[0]).toMatch(/^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/);
  expect(result.err[0]).toMatch(/^recipient age1pq1[02-9ac-hj-np-z]{1952}$/);
});

test("the image creates the local artifact directory for its user", async () => {
  const dockerfile = await readFile(new URL("../../Dockerfile", import.meta.url), "utf8");
  expect(/install -d -o 10001 -g 10001 [^\n]*/.exec(dockerfile)?.[0].split(" ")).toContain(ARTIFACT_DIRECTORY);
});
