import { discoverExport } from "./discovery.ts";
import type { ErrorCode } from "./errors.ts";

type WriteReach = "live" | "mode";

type RowAccess = "read" | "write";

export interface AuthzRow {
  permission?: string;
  scope?: string;
  access?: RowAccess;
  writes?: WriteReach;
  liveDenied?: ErrorCode;
  reseller?: boolean | "licensed";
  resellerPermission?: string;
}

export type AuthzMatrix = Readonly<Record<string, AuthzRow>>;

function isAuthzMatrix(value: unknown): value is AuthzMatrix {
  return typeof value === "object" && value !== null;
}

const SOURCE_ROOT = new URL("../", import.meta.url);

export async function discoverAuthzMatrix(root: URL = SOURCE_ROOT): Promise<AuthzMatrix> {
  const matrix: Record<string, AuthzRow> = {};
  for (const { file, value } of await discoverExport(root, ".authz.ts", "authz", isAuthzMatrix)) {
    for (const [operationId, row] of Object.entries(value)) {
      if (Object.hasOwn(matrix, operationId)) {
        throw new Error(`${file} declares ${operationId}, already declared by another matrix`);
      }
      if (!row.permission && !row.scope) {
        throw new Error(`${file} declares ${operationId} without a permission or a scope`);
      }
      matrix[operationId] = row;
    }
  }
  return matrix;
}

export const AUTHZ_MATRIX = await discoverAuthzMatrix();
