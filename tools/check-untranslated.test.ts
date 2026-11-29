import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { findUntranslated, findUntranslatedApi } from "./check-untranslated.ts";

const panel = (code: string) => findUntranslated("view.tsx", code).length;
const api = (code: string) => findUntranslatedApi("feature.service.ts", code).length;

test("un texto plano dentro de JSX pasado por un atributo que no es de texto falla, y con Trans pasa", () => {
  assert.equal(panel("export const View = () => <Dialog footer={<Button>Done</Button>} />;"), 1);
  assert.equal(panel("export const View = () => <Dialog footer={<Button><Trans>Done</Trans></Button>} />;"), 0);
});

test("el mismo texto en la misma línea se reporta una vez", () => {
  assert.equal(panel('export const View = () => <p title="Same text">{"Same text"}</p>;'), 1);
});

test("un texto plano en JSX falla y el mismo con Trans pasa", () => {
  assert.equal(panel("export const View = () => <p>Plain text</p>;"), 1);
  assert.equal(panel("export const View = () => <p><Trans>Plain text</Trans></p>;"), 0);
});

test("document.title con un literal falla y con t pasa", () => {
  assert.equal(panel('document.title = "Plain title here";'), 1);
  assert.equal(panel("document.title = t(msg`Plain title here`);"), 0);
});

test("un aria-label plano falla y con t pasa", () => {
  assert.equal(panel('export const View = () => <button aria-label="Close dialog" />;'), 1);
  assert.equal(panel("export const View = () => <button aria-label={t(msg`Close dialog`)} />;"), 0);
});

test("un mensaje de zod plano falla y con el id de un descriptor pasa", () => {
  assert.equal(api('const A = z.string().min(1, "Required field");'), 1);
  assert.equal(api('const A = z.string().refine((value) => value !== "", "must be good");'), 1);
  assert.equal(api('const A = z.string().min(1, defineMessage("Required field").id);'), 0);
  assert.equal(api('const A = z.string().min(1, { error: defineMessage("Required field").id });'), 0);
});

test("un issues.push plano falla y con un descriptor pasa", () => {
  assert.equal(api('issues.push("schedule: only cron processes");'), 1);
  assert.equal(api('const issues = [ok ? null : "retain: keep between 1 and 365"];'), 1);
  assert.equal(api('issues.push({ message: defineMessage("schedule: only cron processes"), values: {} });'), 0);
});

test("un new ApiError con un literal plano falla y con un descriptor pasa", () => {
  assert.equal(api('throw new ApiError("invalid_request", "plain English text");'), 1);
  assert.equal(api('throw new ApiError("invalid_request", defineMessage("plain English text"));'), 0);
});

test("las features de window.open pasan y la misma cadena devuelta por una función falla", () => {
  assert.equal(panel('window.open(url, "", "popup, width=800, height=600");'), 0);
  assert.equal(panel('const features = () => "popup, width=800, height=600";'), 1);
});

test("el message de un msg con contexto pasa, y un message suelto falla", () => {
  assert.equal(panel('const name = msg({ message: "database service", context: "toast resource" });'), 0);
  assert.equal(panel('toast({ message: "Database service created" });'), 1);
});

test("un StripeApiError con un literal plano pasa y un ApiError sigue fallando", () => {
  assert.equal(api('throw new StripeApiError(0, { type: "x", message: "plain English text" });'), 0);
  assert.equal(api('throw new ApiError("invalid_request", "plain English text");'), 1);
});

test("a folder that does not exist fails with no files found instead of passing", () => {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, "check-untranslated.ts"), "no-such-folder"], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no files found under no-such-folder/);
});
