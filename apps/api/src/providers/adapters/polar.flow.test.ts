import { useHarness } from "../../infra/testing.ts";
import { adapterCases } from "./testing/adapter-cases.ts";
import { PolarSandbox } from "./testing/polar.api.fake.ts";

const harness = useHarness("polar_flow");

adapterCases(harness, "polar", (now) => new PolarSandbox(now));
