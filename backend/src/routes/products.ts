/**
 * FR-040 (MVP subset: flat product master). The supplier link is what gives a
 * product its lead time (FR-042/043); unit price/cost value the reorder list.
 */

import { z } from "zod";

import { requireUser } from "../auth";
import { currentTenantId, withTenant } from "../db";
import { handle, HttpError, json, parseJson } from "../http";

const ProductCreate = z.object({
  sku: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  category: z.string().max(120).nullish(),
  case_pack_size: z.number().int().positive().default(1),
  /** References suppliers.code; omit for "tenant default lead time". */
  supplier_code: z.string().max(32).nullish(),
  unit_cost: z.number().nonnegative().nullish(),
  unit_price: z.number().nonnegative().nullish(),
});

export const productOut = {
  id: true,
  sku: true,
  name: true,
  category: true,
  case_pack_size: true,
  unit_cost: true,
  unit_price: true,
  supplier: { select: { id: true, code: true, name: true, lead_time_days: true } },
} as const;

/** GET /products */
export const listProducts = handle(async (req) => {
  const user = await requireUser(req);
  const products = await withTenant(user.tenantId, (tx) =>
    tx.product.findMany({ select: productOut, orderBy: { sku: "asc" } }),
  );
  return json(products);
});

/** POST /products */
export const createProduct = handle(async (req) => {
  const user = await requireUser(req);
  const body = await parseJson(req, ProductCreate);
  const product = await withTenant(user.tenantId, async (tx) => {
    let supplier_id: string | null = null;
    if (body.supplier_code) {
      const supplier = await tx.supplier.findFirst({ where: { code: body.supplier_code }, select: { id: true } });
      if (!supplier) throw new HttpError(422, `Unknown supplier_code '${body.supplier_code}'`);
      supplier_id = supplier.id;
    }
    return tx.product.create({
      // tenant_id intentionally NOT taken from the request -- it's read back
      // from the transaction's RLS context, and WITH CHECK enforces it anyway.
      data: {
        tenant_id: await currentTenantId(tx),
        sku: body.sku,
        name: body.name,
        category: body.category ?? null,
        case_pack_size: body.case_pack_size,
        supplier_id,
        unit_cost: body.unit_cost ?? null,
        unit_price: body.unit_price ?? null,
      },
      select: productOut,
    });
  });
  return json(product, 201);
});
