import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export interface Trial {
  id: string;
  productId: string;
  licenseId: string;
  customerId: string;
  source: string;
  instance: string | null;
  endsAt: string;
  selfExtendedAt: string | null;
  salesExtendedSeconds: number;
  convertedAt: string | null;
  endedAt: string | null;
  createdAt: string;
}

export const TRIALS_KEY = ["trials"] as const;

export const trialsQuery = (productId: string | null) =>
  pagedQuery<Trial>([...TRIALS_KEY, productId], withQuery("/v1/trials", { productId }));

export type TrialState = "converted" | "ended" | "active";

export function trialState(trial: Trial): TrialState {
  if (trial.convertedAt) {
    return "converted";
  }
  return trial.endedAt ? "ended" : "active";
}
