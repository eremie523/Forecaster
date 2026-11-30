/**
 * JWT + password hashing, and the request -> CurrentUser step every non-auth
 * route goes through. The tenant id comes ONLY from the verified JWT -- never
 * from a request body or query param.
 */

import { jwtVerify, SignJWT } from "jose";

import { settings } from "./config";
import { HttpError } from "./http";

export type UserRole = "owner" | "purchasing_manager";

export interface CurrentUser {
  userId: string;
  tenantId: string;
  role: UserRole;
}

const secret = new TextEncoder().encode(settings.jwtSecret);

// --- Passwords ---------------------------------------------------------------
// Bun.password.verify auto-detects the algorithm from the hash, so bcrypt
// hashes written by the old passlib backend still verify; new hashes are argon2id.

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id" });
}

export async function verifyPassword(plain: string, hashed: string): Promise<boolean> {
  try {
    return await Bun.password.verify(plain, hashed);
  } catch {
    return false; // malformed / unknown hash format
  }
}

// --- Tokens ------------------------------------------------------------------

export function createAccessToken(userId: string, tenantId: string, role: UserRole): Promise<string> {
  return new SignJWT({ tenant_id: tenantId, role })
    .setProtectedHeader({ alg: settings.jwtAlgorithm })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${settings.jwtExpireMinutes}m`)
    .sign(secret);
}

async function decodeAccessToken(token: string): Promise<CurrentUser> {
  const { payload } = await jwtVerify(token, secret, { algorithms: [settings.jwtAlgorithm] });
  const { sub, tenant_id, role } = payload as { sub?: unknown; tenant_id?: unknown; role?: unknown };
  if (typeof sub !== "string" || typeof tenant_id !== "string" || typeof role !== "string") {
    throw new Error("Token missing required claims");
  }
  return { userId: sub, tenantId: tenant_id, role: role as UserRole };
}

// --- Request guards ------------------------------------------------------------

const unauthorized = (detail: string) => new HttpError(401, detail);

export async function requireUser(req: Request): Promise<CurrentUser> {
  const header = req.headers.get("Authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) throw unauthorized("Not authenticated");
  try {
    return await decodeAccessToken(header.slice(7).trim());
  } catch {
    throw unauthorized("Invalid or expired token");
  }
}

export async function requireOwner(req: Request): Promise<CurrentUser> {
  const user = await requireUser(req);
  if (user.role !== "owner") throw new HttpError(403, "Owner role required");
  return user;
}
