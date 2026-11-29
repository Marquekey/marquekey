import { z } from "zod";
import { liveOrTestSchema } from "../primitives.ts";
import { jwsSchema } from "./common.ts";

export const trialClaimBodySchema = z.object({ claim: jwsSchema });
export type TrialClaimBody = z.infer<typeof trialClaimBodySchema>;

export const trialRequestBodySchema = z.object({ request: jwsSchema, mode: liveOrTestSchema });
export type TrialRequestBody = z.infer<typeof trialRequestBodySchema>;

export const trialRequestCreatedSchema = z.object({ url: z.string().min(1) });
export type TrialRequestCreated = z.infer<typeof trialRequestCreatedSchema>;
