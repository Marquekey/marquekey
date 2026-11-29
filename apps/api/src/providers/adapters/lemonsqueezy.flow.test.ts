import { useHarness } from "../../infra/testing.ts";
import { adapterCases } from "./testing/adapter-cases.ts";
import { LemonSqueezySandbox } from "./testing/lemonsqueezy.api.fake.ts";

const harness = useHarness("lemonsqueezy_flow");

adapterCases(harness, "lemonsqueezy", (now) => new LemonSqueezySandbox(now));
