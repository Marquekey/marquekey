import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import type { AdminCommand } from "../infra/admin.registry.ts";
import { setConnectPlatform } from "./stripe-connections.connect.ts";

export const commands: AdminCommand[] = LIVE_OR_TEST_MODES.map((mode) => ({
  usage: `stripe connect set ${mode}`,
  run: async (deps, _args, io) => {
    const { webhookEndpointId } = await setConnectPlatform(deps, mode, await io.stdin());
    io.out(`Stripe Connect is set up for ${mode} mode; its webhook endpoint is ${webhookEndpointId}`);
    io.err("add the redirect URI /v1/stripe/connect/callback of the public URL to the Connect settings in Stripe");
  },
}));
