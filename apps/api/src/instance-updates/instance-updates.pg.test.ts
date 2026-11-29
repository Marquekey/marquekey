import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const IMAGES = JSON.parse(readFileSync(new URL("../../../../tools/install/images.json", import.meta.url), "utf8"));
const TEMPLATE = readFileSync(new URL("../../../../tools/install/marquekey.install.sh", import.meta.url), "utf8");
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
let container = "";

afterAll(() => {
  if (container) {
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  }
});

function psql(sql: string) {
  return spawnSync(
    "docker",
    ["exec", "-i", container, "psql", "-At", "-U", "marquekey", "-d", "marquekey", "-c", sql],
    {
      encoding: "utf8",
    },
  );
}

function inPostgres(command: string, input?: Buffer) {
  return spawnSync("docker", ["exec", "-i", container, "sh", "-c", command], { input, maxBuffer: 64 * 1024 * 1024 });
}

test.skipIf(!hasDocker)(
  "the dump and the restore of the installer bring back the rows written before the update and drop the ones of the broken migration",
  () => {
    expect(TEMPLATE).toContain("compose exec -T postgres pg_dump -Fc -U marquekey marquekey");
    expect(TEMPLATE).toContain("compose exec -T postgres dropdb --force --if-exists -U marquekey marquekey");
    expect(TEMPLATE).toContain("compose exec -T postgres pg_restore --no-owner -U marquekey -d marquekey");
    const started = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "-e",
        "POSTGRES_USER=marquekey",
        "-e",
        "POSTGRES_PASSWORD=marquekey",
        "-e",
        "POSTGRES_DB=marquekey",
        IMAGES.postgres,
      ],
      { encoding: "utf8" },
    );
    container = started.stdout.trim();
    for (let attempt = 0; attempt < 60 && psql("select 1").status !== 0; attempt++) {
      spawnSync("sleep", ["1"]);
    }
    expect(psql("create table licenses (id text primary key); insert into licenses values ('before');").status).toBe(0);
    const dump = inPostgres("pg_dump -Fc -U marquekey marquekey");
    expect(dump.status).toBe(0);
    expect(psql("alter table licenses add column broken int; insert into licenses values ('after', 1);").status).toBe(
      0,
    );
    expect(inPostgres("dropdb --force --if-exists -U marquekey marquekey").status).toBe(0);
    expect(inPostgres("createdb -U marquekey marquekey").status).toBe(0);
    expect(inPostgres("pg_restore --no-owner -U marquekey -d marquekey", dump.stdout).status).toBe(0);
    expect(psql("select string_agg(id, ',') from licenses").stdout.trim()).toBe("before");
    expect(psql("select count(*) from information_schema.columns where column_name = 'broken'").stdout.trim()).toBe(
      "0",
    );
    expect(inPostgres("dropdb --force --if-exists -U marquekey marquekey").status).toBe(0);
    expect(inPostgres("createdb -U marquekey marquekey").status).toBe(0);
    expect(inPostgres("pg_restore --no-owner -U marquekey -d marquekey", dump.stdout).status).toBe(0);
    expect(psql("select string_agg(id, ',') from licenses").stdout.trim()).toBe("before");
  },
  180_000,
);
