import { test } from "bun:test";
import { useHarness, useHarnesses } from "../../testing.ts";

const label = process.env.MARQUEKEY_PROBE_LABEL ?? "probe";
useHarness(label);
useHarnesses(label, 2, async () => {});

test("never reached because the harness setup times out", () => {});
