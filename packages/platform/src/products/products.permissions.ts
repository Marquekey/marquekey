import { permission } from "../entries.ts";

export const PERMISSIONS = {
  "products:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
  "product_hosts:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "test",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
  "catalog:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "read",
    sales: "read",
    support: "read",
    viewer: "read",
  }),
  "metadata_schemas:manage": permission("01", {
    owner: "full",
    admin: "full",
    developer: "read",
    sales: "none",
    support: "none",
    viewer: "none",
  }),
} as const;
