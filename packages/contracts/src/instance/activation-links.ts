import { z } from "zod";
import { jwsSchema } from "./common.ts";

export const activationLinkRedeemBodySchema = z.object({ request: jwsSchema });
export type ActivationLinkRedeemBody = z.infer<typeof activationLinkRedeemBodySchema>;
