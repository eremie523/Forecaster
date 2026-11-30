/** FR-042/043 (MVP subset: code, name, lead time; null lead time -> tenant default). */

import { z } from "zod";

import { requireUser } from "../auth";
import { currentTenantId, withTenant } from "../db";
import { handle, json, parseJson } from "../http";

const SupplierCreate = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(255),
  lead_time_days: z.number().int().min(0).max(365).nullish(),
});

const supplierOut = { id: true, code: true, name: true, lead_time_days: true } as const;

/** GET /suppliers */
export const listSuppliers = handle(async (req) => {
  const user = await requireUser(req);
  const suppliers = await withTenant(user.tenantId, (tx) =>
    tx.supplier.findMany({ select: supplierOut, orderBy: { code: "asc" } }),
  );
  return json(suppliers);
});

/** POST /suppliers */
export const createSupplier = handle(async (req) => {
  const user = await requireUser(req);
  const body = await parseJson(req, SupplierCreate);
  const supplier = await withTenant(user.tenantId, async (tx) =>
    tx.supplier.create({
      data: {
        tenant_id: await currentTenantId(tx),
        code: body.code,
        name: body.name,
        lead_time_days: body.lead_time_days ?? null,
      },
      select: supplierOut,
    }),
  );
  return json(supplier, 201);
});
