import { afterAll, expect, test } from "bun:test";
import { REMOVE_HOSTS_TIMEOUT_MS, release, removeHosts, startHost } from "./install.test-host.ts";

afterAll(removeHosts, REMOVE_HOSTS_TIMEOUT_MS);

const SECRETS = [
  "MARQUEKEY_KEK",
  "MARQUEKEY_SESSION_SECRET",
  "MARQUEKEY_STORE_SECRET",
  "POSTGRES_PASSWORD",
  "MARQUEKEY_TLS_ASK_SECRET",
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
];

test("the requirements are checked together before anything changes", async () => {
  const host = await startHost();
  await host.exec("touch /state/docker-down");
  const result = await host.install(release(), "--yes");
  expect(result.code).not.toBe(0);
  expect(result.stderr).toMatch(/^error: this server cannot run Marquekey 0\.1\.0:$/m);
  expect(result.stderr).toMatch(/^- start Docker: docker info fails$/m);
  expect(result.stderr).toMatch(/^Nothing changed\.$/m);
  expect(await host.exists("/opt/marquekey")).toBe(false);

  const old = await startHost();
  await old.write("/state/docker-version", "20.10.1\n");
  const outdated = await old.install(release(), "--yes");
  expect(outdated.stderr).toMatch(/^- Docker Engine 20 is too old: Marquekey needs 24 or later$/m);
});

test("without --yes and without a terminal nothing is installed", async () => {
  const host = await startHost();
  const result = await host.install(release());
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("run again with --yes");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
});

test("an image with an invalid signature is not installed", async () => {
  const host = await startHost();
  await host.exec("touch /state/bad-signature");
  const result = await host.install(release(), "--yes --domain licenses.example.test");
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("is not signed by the release workflow of Marquekey; nothing was installed");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  expect(await host.exists("/opt/marquekey/compose.yml")).toBe(false);
  const calls = await host.read("/state/calls");
  expect(calls).toContain(
    "verify --certificate-identity-regexp ^https://github\\.com/example-org/example-repo/\\.github/workflows/release\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$ --certificate-oidc-issuer https://token.actions.githubusercontent.com ghcr.io/marquekey/server@sha256:",
  );
  expect(calls).not.toMatch(/compose .* up/);
});

test("an install with Caddy writes the secrets once, the tls-allowed secret in the Caddyfile and the setup link only in its output", async () => {
  const host = await startHost();
  const first = await host.install(
    release(),
    "--yes --domain licenses.example.test --host store.example.test --host portal.example.test",
  );
  expect(first.code).toBe(0);
  expect(await host.exists("/opt/marquekey/update/admin-errors.log")).toBe(false);
  const env = await host.env();
  for (const name of SECRETS) {
    expect(env[name]?.length ?? 0).toBeGreaterThan(20);
  }
  expect(Buffer.from(env.MARQUEKEY_KEK ?? "", "base64").length).toBe(32);
  expect(env.MARQUEKEY_PUBLIC_URL).toBe("https://licenses.example.test");
  expect(env.DATABASE_MIGRATION_URL).toBe(`postgres://marquekey:${env.POSTGRES_PASSWORD}@postgres:5432/marquekey`);
  expect(env.DATABASE_URL).toMatch(/^postgres:\/\/marquekey_app:[0-9a-f]{64}@postgres:5432\/marquekey$/);
  expect(await host.mode("/opt/marquekey/.env")).toBe("600");
  expect(await host.mode("/opt/marquekey/Caddyfile")).toBe("600");
  const caddyfile = await host.read("/opt/marquekey/Caddyfile");
  expect(caddyfile).toContain(`header_up marquekey-internal "${env.MARQUEKEY_TLS_ASK_SECRET}"`);
  expect(caddyfile).toContain("ask http://127.0.0.1:5555/v1/internal/tls-allowed");
  expect(caddyfile).toMatch(/\ton_demand_tls \{\n\t\task http:\/\/127\.0\.0\.1:5555\/v1\/internal\/tls-allowed\n/);
  expect(caddyfile).toContain("(pq_tls) {\n\ttls {\n\t\tcurves x25519mlkem768 x25519 secp256r1\n\t}\n}\n");
  expect(caddyfile).toMatch(/https:\/\/ \{\n\timport pq_tls\n\ttls \{\n\t\ton_demand\n\t\}/);
  expect(caddyfile).toContain(
    "licenses.example.test, store.example.test, portal.example.test {\n\timport pq_tls\n\treverse_proxy server:4100\n}",
  );
  expect(caddyfile.match(/^\timport pq_tls$/gm)).toHaveLength(2);
  expect((await host.read("/state/tls-secret")).trim()).toBe(env.MARQUEKEY_TLS_ASK_SECRET ?? "");
  expect(JSON.parse(await host.read("/state/installer-settings"))).toEqual([
    { name: "installer.hosts", value: ["store.example.test", "portal.example.test"] },
    { name: "security.trustedProxyHops", value: 1 },
  ]);
  expect((await host.read("/state/server-hops")).trim()).toBe("1");
  expect((await host.read("/state/order")).split("\n").filter(Boolean)).toEqual(["apply", "server-up"]);
  const compose = await host.read("/opt/marquekey/compose.yml");
  expect(compose).toContain(`image: ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`);
  expect(compose).toMatch(/image: docker\.io\/library\/postgres:18-alpine@sha256:[0-9a-f]{64}/);
  expect(compose).toContain('"127.0.0.1:4100:4100"');
  expect(compose).toContain("env_file: .env");
  expect(compose).not.toContain(env.MARQUEKEY_KEK ?? "");
  expect(first.stdout).toContain("mk_setup_FAKELINK0001");
  expect(first.stdout).toContain("Only /opt/marquekey/.env and the recovery key you save in the setup can recover");
  const files = await host.exec("grep -rl mk_setup_FAKELINK0001 /opt/marquekey /usr/local/bin || true");
  expect(files.stdout.trim()).toBe("");
  expect(await host.mode("/opt/marquekey/backups")).toBe("700");
  expect((await host.exec("stat -c '%u' /opt/marquekey/backups")).stdout.trim()).toBe("10001");
  expect(await host.exists("/usr/local/bin/marquekey-admin")).toBe(true);
  expect(await host.mode("/opt/marquekey/marquekey.sh")).toBe("700");

  const second = await host.install(release(), "--yes");
  expect(second.code).toBe(0);
  expect(JSON.parse(await host.read("/state/installer-settings"))).toEqual([
    { name: "installer.hosts", value: ["store.example.test", "portal.example.test"] },
  ]);
  expect(await host.env()).toEqual(env);
  expect(await host.read("/opt/marquekey/Caddyfile")).toBe(caddyfile);
  expect(second.stdout).not.toContain("mk_setup_");
});

test("without a domain the server listens on its port, with no Caddy and no proxy hop", async () => {
  const host = await startHost();
  const result = await host.install(release(), "--yes");
  expect(result.code).toBe(0);
  expect((await host.env()).MARQUEKEY_PUBLIC_URL).toBe("http://localhost:4100");
  const compose = await host.read("/opt/marquekey/compose.yml");
  expect(compose).not.toContain("caddy");
  expect(compose).toContain('"127.0.0.1:4100:4100"');
  expect(await host.exists("/opt/marquekey/Caddyfile")).toBe(false);
  expect(JSON.parse(await host.read("/state/installer-settings"))[1]).toEqual({
    name: "security.trustedProxyHops",
    value: 0,
  });
});

test("the registry token goes to docker login on stdin, with its own DOCKER_CONFIG of mode 700", async () => {
  const host = await startHost();
  const token = "dckr_pat_readonly_example_token";
  const result = await host.install(release(), `--yes --registry-token ${token}`);
  expect(result.code).toBe(0);
  expect(await host.read("/state/login-stdin")).toBe(token);
  expect((await host.read("/state/login-config-mode")).trim()).toBe("700");
  expect(await host.mode("/opt/marquekey/.docker")).toBe("700");
  expect(await host.exists("/root/.docker")).toBe(false);
  const calls = await host.read("/state/calls");
  expect(calls).toContain("docker login --username marquekey --password-stdin ghcr.io");
  expect(calls).not.toContain(token);
  const configs = (await host.read("/state/docker-configs")).split("\n").filter(Boolean);
  expect(configs.every((config) => config === "/opt/marquekey/.docker" || config === "unset")).toBe(true);
  expect(configs.filter((config) => config === "/opt/marquekey/.docker").length).toBeGreaterThan(3);
  await host.exec("touch /state/bad-token");
  const refused = await host.install(release(), "--yes --registry-token wrong");
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("the registry refused the token");
});

test("a host or a domain with a line break or other characters is refused before anything changes", async () => {
  const host = await startHost();
  for (const args of [
    `--host "$(printf 'store.example.test\\nevil.example.test')"`,
    `--domain "$(printf 'licenses.example.test\\nx')"`,
    `--domain 'licenses.example.test;id'`,
    `--public-url "$(printf 'https://a.example.test\\nb')"`,
  ]) {
    const result = await host.install(release(), `--yes ${args}`);
    expect(result.code).not.toBe(0);
    expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  }
});

test("without Caddy the server is published on every interface only when the public URL is external", async () => {
  const external = await startHost();
  const result = await external.install(release(), "--yes --no-caddy --public-url https://licenses.example.test");
  expect(result.code).toBe(0);
  expect(await external.read("/opt/marquekey/compose.yml")).toContain('"4100:4100"');
});

test("with --no-public-port the server stays on 127.0.0.1 for a proxy on the host, also on the next run", async () => {
  const host = await startHost();
  const args = "--yes --no-caddy --public-url https://licenses.example.test";
  expect((await host.install(release(), `${args} --no-public-port`)).code).toBe(0);
  expect(await host.read("/opt/marquekey/compose.yml")).toContain('"127.0.0.1:4100:4100"');
  expect(await host.read("/opt/marquekey/installer.env")).toContain("PUBLIC_PORT=no");
  expect((await host.install(release(), args)).code).toBe(0);
  expect(await host.read("/opt/marquekey/compose.yml")).toContain('"127.0.0.1:4100:4100"');
  expect((await host.install(release(), `${args} --public-port`)).code).toBe(0);
  expect(await host.read("/opt/marquekey/compose.yml")).toContain('"4100:4100"');
  expect(await host.read("/opt/marquekey/compose.yml")).not.toContain("127.0.0.1:4100");
});

test("a public URL the signed format would reject is refused before anything changes", async () => {
  const host = await startHost();
  for (const url of [
    "https://Licenses.example.test",
    "https://licenses.example.test.",
    "https://licenses_x.example.test",
    "https://user@licenses.example.test",
    "https://licenses.example.test:080",
    "https://licenses.example.test:99999",
    "https://licenses.example.test:0",
    "http://licenses.example.test",
  ]) {
    const result = await host.install(release(), `--yes --public-url '${url}'`);
    expect(result.code).not.toBe(0);
    expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  }
  const ok = await host.install(release(), "--yes --public-url https://licenses.example.test:8443");
  expect(ok.code).toBe(0);
});

test("a token on the command line works but warns, and the token file is read from its path", async () => {
  const host = await startHost();
  const flag = await host.install(release(), "--yes --registry-token dckr_pat_flag_token");
  expect(flag.stderr).toContain("prefer --registry-token-file <path>");
  await host.write("/root/token", "dckr_pat_file_token");
  const file = await host.install(release(), "--yes --registry-token-file /root/token");
  expect(file.code).toBe(0);
  expect(file.stderr).not.toContain("prefer --registry-token-file");
  expect(await host.read("/state/login-stdin")).toBe("dckr_pat_file_token");
});

const JOIN_ENV = (database: string) =>
  [
    `DATABASE_URL=${database}`,
    `MARQUEKEY_KEK=${"k".repeat(44)}`,
    `MARQUEKEY_SESSION_SECRET=${"s".repeat(64)}`,
    `MARQUEKEY_STORE_SECRET=${"t".repeat(64)}`,
    "MARQUEKEY_PUBLIC_URL=https://licenses.example.test",
    `MARQUEKEY_TLS_ASK_SECRET=${"a".repeat(64)}`,
    "",
  ].join("\n");
const EXTERNAL_DATABASE =
  "postgres://marquekey:s3cret@db-a:5432,db-b:5432/marquekey?target_session_attrs=read-write&connect_timeout=5";

test("ha join starts a node from the copied .env, against the external database and without a Postgres of its own", async () => {
  const host = await startHost();
  await host.write("/copied.env", JOIN_ENV(EXTERNAL_DATABASE));
  await host.write("/install.sh", await release());
  const result = await host.exec("sh /install.sh admin ha join --env-file /copied.env --yes --no-caddy");
  expect(result.stderr).not.toContain("error:");
  expect(result.code).toBe(0);
  expect(await host.read("/opt/marquekey/.env")).toBe(JOIN_ENV(EXTERNAL_DATABASE));
  expect(await host.mode("/opt/marquekey/.env")).toBe("600");
  const compose = await host.read("/opt/marquekey/compose.yml");
  expect(compose).not.toContain("postgres");
  expect(compose).toContain("marquekey-server");
  expect(await host.read("/state/admin-calls")).toContain("run ha join");
  expect(await host.read("/state/calls")).not.toMatch(/ up -d postgres/);
  expect(await host.exists("/usr/local/bin/marquekey-admin")).toBe(true);
  expect(result.stdout).toContain("/readyz");
});

test("ha join without the license or with the wrong keys leaves nothing behind", async () => {
  const host = await startHost();
  await host.exec("touch /state/fail-ha-join");
  await host.write("/copied.env", JOIN_ENV(EXTERNAL_DATABASE));
  await host.write("/install.sh", await release());
  const result = await host.exec("sh /install.sh admin ha join --env-file /copied.env --yes --no-caddy");
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("this server cannot join the instance; nothing was started");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  expect(await host.exists("/opt/marquekey/compose.yml")).toBe(false);
  expect(await host.read("/state/calls")).not.toMatch(/compose .* up/);
});

test("ha join that fails at the registry login or the image check removes the copied .env and can run again", async () => {
  const host = await startHost();
  await host.write("/copied.env", JOIN_ENV(EXTERNAL_DATABASE));
  await host.write("/install.sh", await release());
  const join = (args = "") => host.exec(`sh /install.sh admin ha join --env-file /copied.env --yes --no-caddy ${args}`);
  await host.exec("touch /state/bad-signature");
  const unsigned = await join();
  expect(unsigned.code).not.toBe(0);
  expect(unsigned.stderr).toContain("is not signed by the release workflow of Marquekey");
  expect(await host.exists("/opt/marquekey")).toBe(false);
  await host.exec("rm /state/bad-signature; touch /state/bad-token");
  const refused = await join("--registry-token-file /copied.env");
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("the registry refused the token");
  expect(await host.exists("/opt/marquekey")).toBe(false);
  await host.exec("rm /state/bad-token");
  const joined = await join();
  expect(joined.code).toBe(0);
  expect(await host.read("/opt/marquekey/.env")).toBe(JOIN_ENV(EXTERNAL_DATABASE));
});

test("ha join on a server that keeps an older /opt/marquekey removes only what the join wrote", async () => {
  const host = await startHost();
  await host.write("/opt/marquekey/notes.txt", "kept");
  await host.write("/copied.env", JOIN_ENV(EXTERNAL_DATABASE));
  await host.write("/install.sh", await release());
  await host.exec("touch /state/bad-signature");
  expect((await host.exec("sh /install.sh admin ha join --env-file /copied.env --yes --no-caddy")).code).not.toBe(0);
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  expect(await host.exists("/opt/marquekey/.docker")).toBe(false);
  expect(await host.exists("/opt/marquekey/.lock")).toBe(false);
  expect(await host.read("/opt/marquekey/notes.txt")).toBe("kept");
});

test("ha join refuses a .env without its secrets, a node that points to its own Postgres and a server already in use", async () => {
  const host = await startHost();
  await host.write("/install.sh", await release());
  const join = () => host.exec("sh /install.sh admin ha join --env-file /copied.env --yes --no-caddy");
  expect((await host.exec("sh /install.sh admin ha join --yes")).stderr).toContain("usage: marquekey-admin ha join");
  await host.write("/copied.env", "DATABASE_URL=postgres://db/marquekey\n");
  expect((await join()).stderr).toContain("/copied.env has no MARQUEKEY_KEK");
  await host.write("/copied.env", JOIN_ENV("postgres://marquekey:p@postgres:5432/marquekey"));
  expect((await join()).stderr).toContain("uses the Postgres of its own server");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  await host.write("/copied.env", JOIN_ENV(EXTERNAL_DATABASE));
  expect((await join()).code).toBe(0);
  expect((await join()).stderr).toContain("already runs a Marquekey node");
});

test("a first node with an external database leaves the Postgres of the installer out", async () => {
  const host = await startHost();
  await host.write("/opt/marquekey/.env", JOIN_ENV(EXTERNAL_DATABASE));
  const result = await host.install(release(), "--yes --no-caddy");
  expect(result.code).toBe(0);
  expect(await host.read("/opt/marquekey/compose.yml")).not.toContain("postgres");
  expect((await host.env()).DATABASE_URL).toBe(EXTERNAL_DATABASE);
});
