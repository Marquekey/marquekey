import { activations } from "@marquekey/db/activations";
import { dataExports } from "@marquekey/db/cloud-data";
import { licenseDocuments } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { products } from "@marquekey/db/products";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, count, desc, eq, exists, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { assertCloud } from "../cloud-billing/cloud-billing.service.ts";
import { enterMoving, leaveMoving } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { SRC_URL_SCHEME } from "../infra/host-routing.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { detachVendorConnections } from "../stripe-connections/stripe-connections.service.ts";
import { createExport, isExportInProgress } from "./cloud-data.export.ts";
import { exportView, sealingKeyOf } from "./cloud-data.service.ts";

function notMoving() {
  return new AppError("invalid_transition", defineMessage("this vendor is not moving to self-hosted"));
}

function normalizedUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(
      "invalid_request",
      defineMessage("url: enter the address of the self-hosted server"),
      {},
      { setting: "url" },
    );
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new AppError(
      "invalid_request",
      defineMessage("url: enter the https address of the self-hosted server, like https://licenses.example.com"),
      {},
      { setting: "url" },
    );
  }
  return url.origin;
}

async function lockedVendor(tx: Tx, vendorId: string) {
  const [vendor] = await tx
    .select({ status: vendors.status, movedToUrl: vendors.movedToUrl, movedAt: vendors.movedAt })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("no key update");
  if (!vendor) {
    throw new AppError("not_found", defineMessage("this vendor does not exist"));
  }
  return vendor;
}

function externalSourceJoin() {
  return and(
    eq(productHosts.vendorId, products.vendorId),
    eq(productHosts.productId, products.id),
    eq(productHosts.source, "external"),
    isNotNull(productHosts.verifiedAt),
    sql`${products.srcUrl} = ${SRC_URL_SCHEME} || ${productHosts.host}`,
  );
}

async function hasExternalSource(tx: Tx | Deps["db"], vendorId: string) {
  const [found] = await tx
    .select({ id: products.id })
    .from(products)
    .innerJoin(productHosts, externalSourceJoin())
    .where(and(eq(products.vendorId, vendorId), isNotNull(products.srcUrl)))
    .limit(1);
  return found !== undefined;
}

export async function pendingActivations(db: Deps["db"], vendorId: string, movedToUrl: string | null) {
  if (movedToUrl === null) {
    return 0;
  }
  const host = new URL(movedToUrl).hostname;
  const [row] = await db
    .select({ total: count() })
    .from(activations)
    .innerJoin(products, and(eq(products.vendorId, activations.vendorId), eq(products.id, activations.productId)))
    .leftJoin(
      licenseDocuments,
      and(eq(licenseDocuments.vendorId, activations.vendorId), eq(licenseDocuments.jti, activations.documentJti)),
    )
    .where(
      and(
        eq(activations.vendorId, vendorId),
        eq(activations.mode, "live"),
        eq(activations.status, "active"),
        exists(db.select({ id: productHosts.productId }).from(productHosts).where(externalSourceJoin())),
        or(isNull(licenseDocuments.srcHost), ne(licenseDocuments.srcHost, host)),
      ),
    );
  return row?.total ?? 0;
}

export async function getMove(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  const [vendor] = await deps.db
    .select({ status: vendors.status, movedToUrl: vendors.movedToUrl, movedAt: vendors.movedAt })
    .from(vendors)
    .where(eq(vendors.id, principal.vendorId));
  if (!vendor) {
    throw new AppError("not_found", defineMessage("this vendor does not exist"));
  }
  const isMoving = vendor.status === "moving" || vendor.movedAt !== null;
  const [finalExport] = isMoving
    ? await deps.db
        .select()
        .from(dataExports)
        .where(eq(dataExports.vendorId, principal.vendorId))
        .orderBy(desc(dataExports.createdAt))
        .limit(1)
    : [];
  return {
    status: vendor.status,
    url: isMoving ? vendor.movedToUrl : null,
    movedAt: vendor.movedAt?.toISOString() ?? null,
    hasChangedSource: isMoving && (await hasExternalSource(deps.db, principal.vendorId)),
    pendingActivations: isMoving ? await pendingActivations(deps.db, principal.vendorId, vendor.movedToUrl) : 0,
    finalExport: finalExport ? exportView(finalExport) : null,
  };
}

export async function startMove(
  deps: Deps,
  principal: Principal,
  input: { url: string; passphrase?: string | undefined; recipient?: string | undefined },
) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  if ((input.passphrase === undefined) === (input.recipient === undefined)) {
    throw new AppError("invalid_request", defineMessage("send a passphrase or an age recipient, not both"));
  }
  const url = normalizedUrl(input.url);
  const key = sealingKeyOf(input);
  const actor = principalActor(principal);
  await deps.db
    .transaction(async (tx) => {
      await enterMoving(tx, principal.vendorId, url);
      const created = await createExport(deps, tx, {
        vendorId: principal.vendorId,
        userId: principal.userId,
        scope: "both",
        key,
        isFinal: true,
        actor,
      });
      await recordEvent(tx, actor, {
        action: "vendor.move_started",
        vendorId: principal.vendorId,
        at: deps.now(),
        data: { url, exportId: created.id },
      });
    })
    .catch((error: unknown) => {
      if (isExportInProgress(error)) {
        throw new AppError("export_in_progress", defineMessage("wait for the running export to finish, then move"));
      }
      throw error;
    });
  return getMove(deps, principal);
}

export async function cancelMove(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  await deps.db.transaction(async (tx) => {
    const vendor = await lockedVendor(tx, principal.vendorId);
    if (vendor.status !== "moving") {
      throw notMoving();
    }
    if (await hasExternalSource(tx, principal.vendorId)) {
      throw new AppError(
        "vendor_moved",
        defineMessage("the instances already talk to {url}; the move cannot be canceled"),
        { url: vendor.movedToUrl ?? "" },
        { url: vendor.movedToUrl },
      );
    }
    const at = deps.now();
    const status = await leaveMoving(tx, principal.vendorId, at, "canceled");
    await recordEvent(tx, principalActor(principal), {
      action: "vendor.move_canceled",
      vendorId: principal.vendorId,
      at,
      data: { status },
    });
  });
  return getMove(deps, principal);
}

export async function finishMove(deps: Deps, principal: Principal) {
  await assertCloud(deps);
  await assertOwnerProof(deps, principal);
  const [vendor] = await deps.db
    .select({ status: vendors.status, movedToUrl: vendors.movedToUrl })
    .from(vendors)
    .where(eq(vendors.id, principal.vendorId));
  if (vendor?.status !== "moving" || vendor.movedToUrl === null) {
    throw notMoving();
  }
  if (!(await hasExternalSource(deps.db, principal.vendorId))) {
    throw new AppError(
      "invalid_transition",
      defineMessage("change the src of a product to {url} before finishing the move"),
      { url: vendor.movedToUrl },
      { url: vendor.movedToUrl },
    );
  }
  const actor = principalActor(principal);
  const disconnected = await detachVendorConnections(deps, principal.vendorId, actor, "refuse");
  await deps.db.transaction(async (tx) => {
    const locked = await lockedVendor(tx, principal.vendorId);
    if (locked.status !== "moving") {
      throw notMoving();
    }
    const at = deps.now();
    await leaveMoving(tx, principal.vendorId, at, "moved");
    await recordEvent(tx, actor, {
      action: "vendor.moved",
      vendorId: principal.vendorId,
      at,
      data: { url: locked.movedToUrl ?? "", disconnectedConnections: disconnected },
    });
  });
  return getMove(deps, principal);
}
