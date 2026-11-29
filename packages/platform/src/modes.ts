import type { LiveOrTest, Mode } from "@marquekey/contracts/primitives";

export type EnvironmentMode = Exclude<Mode, LiveOrTest>;

export function isEnvironmentMode(mode: string): mode is EnvironmentMode {
  return mode.startsWith("e_");
}

export function testOrLive(mode: string): LiveOrTest {
  return mode === "live" ? "live" : "test";
}
