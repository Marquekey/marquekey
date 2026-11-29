import { pagedQuery } from "../../infra/paged.ts";
import { withQuery } from "../../infra/product-scope.ts";

export interface AirgapBatch {
  id: string;
  productId: string;
  requestCount: number;
  okCount: number;
  errorCount: number;
  createdAt: string;
}

export const AIRGAP_BATCHES_KEY = ["airgap-batches"] as const;

export const airgapBatchesQuery = (productId: string | null) =>
  pagedQuery<AirgapBatch>([...AIRGAP_BATCHES_KEY, productId], withQuery("/v1/airgap/batches", { productId }));
