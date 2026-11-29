import { z } from "zod";
import { jwsSchema } from "./common.ts";

export const trialClaimBodySchema = z.object({ claim: jwsSchema });
export type TrialClaimBody = z.infer<typeof trialClaimBodySchema>;
