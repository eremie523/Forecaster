/** FR-044 (MVP subset: code/name/lat/long only, no per-location settings yet). */

import { z } from "zod";

import { requireUser } from "../auth";
import { currentTenantId, withTenant } from "../db";
import { handle, json, parseJson } from "../http";

const LocationCreate = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(255),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
});

const locationOut = { id: true, code: true, name: true, latitude: true, longitude: true } as const;

/** GET /locations */
export const listLocations = handle(async (req) => {
  const user = await requireUser(req);
  const locations = await withTenant(user.tenantId, (tx) =>
    tx.location.findMany({ select: locationOut, orderBy: { code: "asc" } }),
  );
  return json(locations);
});

/** POST /locations */
export const createLocation = handle(async (req) => {
  const user = await requireUser(req);
  const body = await parseJson(req, LocationCreate);
  const location = await withTenant(user.tenantId, async (tx) =>
    tx.location.create({
      data: {
        tenant_id: await currentTenantId(tx),
        code: body.code,
        name: body.name,
        latitude: body.latitude ?? null,
        longitude: body.longitude ?? null,
      },
      select: locationOut,
    }),
  );
  return json(location, 201);
});
