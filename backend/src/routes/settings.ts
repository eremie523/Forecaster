/** Tenant replenishment settings (FR-043 default lead time, service level, review period). */

import { z } from "zod";

import { requireOwner, requireUser } from "../auth";
import { prisma } from "../db";
import { handle, json, parseJson } from "../http";

const settingsOut = {
  name: true,
  country: true,
  default_lead_time_days: true,
  service_level: true,
  review_period_days: true,
  lead_time_cv: true,
} as const;

const SettingsPatch = z
  .object({
    default_lead_time_days: z.number().int().min(0).max(365),
    service_level: z.number().min(0.5).max(0.999),
    review_period_days: z.number().int().min(1).max(90),
    lead_time_cv: z.number().min(0).max(2),
    country: z.string().length(2).toUpperCase(),
  })
  .partial();

// `tenants` has no RLS (it's the boundary), so these queries filter by the
// JWT's tenant id explicitly -- the one table where that's the mechanism.

/** GET /settings */
export const getSettings = handle(async (req) => {
  const user = await requireUser(req);
  return json(await prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: settingsOut }));
});

/** PATCH /settings (owner only) */
export const updateSettings = handle(async (req) => {
  const user = await requireOwner(req);
  const body = await parseJson(req, SettingsPatch);
  return json(await prisma.tenant.update({ where: { id: user.tenantId }, data: body, select: settingsOut }));
});
