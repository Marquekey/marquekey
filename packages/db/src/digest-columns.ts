export type DigestColumns = readonly string[];

export const DIGEST_COLUMNS: DigestColumns = [
  "license_documents.terms_hash",
  "activations.document_terms_hash",
  "offline_requests.request_hash",
  "idempotency_keys.request_hash",
  "audit_chain.prev_hash",
];
