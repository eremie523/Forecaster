import { z } from "zod";

import { createAccessToken, hashPassword, verifyPassword, type UserRole } from "../auth";
import { applyTenantContext, prisma } from "../db";
import { handle, HttpError, json, parseForm, parseJson } from "../http";

const SignupRequest = z.object({
  company_name: z.string().min(1),
  email: z.email(),
  password: z.string().min(1),
});

// OAuth2 password-grant form fields (the frontend posts x-www-form-urlencoded).
const LoginForm = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

interface AuthUserRow {
  id: string;
  tenant_id: string;
  hashed_password: string;
  role: string;
}

/**
 * Pre-auth lookup by email. `users` is RLS-protected and no tenant is known
 * yet, so this goes through the narrow SECURITY DEFINER function defined in
 * the initial migration rather than the ORM.
 */
async function findUserByEmail(email: string): Promise<AuthUserRow | null> {
  const rows = await prisma.$queryRaw<AuthUserRow[]>`
    SELECT id::text, tenant_id::text, hashed_password, role FROM auth_find_user_by_email(${email})
  `;
  return rows[0] ?? null;
}

/** POST /auth/signup -- FR-001 (MVP subset: no email verification yet -- see docs/mvp-scope.md). */
export const signup = handle(async (req) => {
  const body = await parseJson(req, SignupRequest);

  if (await findUserByEmail(body.email)) throw new HttpError(409, "Email already registered");

  const hashed = await hashPassword(body.password);

  const { userId, tenantId } = await prisma.$transaction(async (tx) => {
    // `tenants` carries no RLS (it's the boundary), so it's created before any
    // tenant context exists. This is the one place in the app that legitimately
    // sets a tenant context before the tenant "exists" from the caller's view:
    // `users` has RLS forced, and the WITH CHECK clause rejects the insert otherwise.
    const tenant = await tx.tenant.create({ data: { name: body.company_name } });
    await applyTenantContext(tx, tenant.id);
    const user = await tx.user.create({
      data: { tenant_id: tenant.id, email: body.email, hashed_password: hashed, role: "owner" },
    });
    return { userId: user.id, tenantId: tenant.id };
  });

  return json({ access_token: await createAccessToken(userId, tenantId, "owner"), token_type: "bearer" }, 201);
});

/** POST /auth/login */
export const login = handle(async (req) => {
  const form = await parseForm(req, LoginForm);
  const user = await findUserByEmail(form.username);
  if (!user || !(await verifyPassword(form.password, user.hashed_password))) {
    throw new HttpError(401, "Incorrect email or password");
  }
  const token = await createAccessToken(user.id, user.tenant_id, user.role as UserRole);
  return json({ access_token: token, token_type: "bearer" });
});
