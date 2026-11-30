/**
 * Minimal HTTP plumbing on top of Bun.serve -- no framework.
 *
 * Errors use the same `{ "detail": ... }` envelope the FastAPI backend did, so
 * the frontend's error handling doesn't change.
 */

import { z } from "zod";

import { settings } from "./config";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: unknown,
  ) {
    super(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, jsonReplacer), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Prisma Decimals / BigInts don't JSON.stringify to numbers on their own.
 * Decimal has a toJSON() (-> string) that runs *before* the replacer sees the
 * value, so look at the raw value on the holder object instead.
 */
function jsonReplacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];
  if (typeof raw === "bigint") return Number(raw);
  if (raw !== null && typeof raw === "object" && "toNumber" in raw && typeof raw.toNumber === "function") {
    return raw.toNumber();
  }
  return value;
}

/** Parses + validates a JSON body; 422 with zod issues on failure (FastAPI-style). */
export async function parseJson<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(422, [{ loc: ["body"], msg: "Request body must be valid JSON", type: "json_invalid" }]);
  }
  return validate(raw, schema, "body");
}

/** Like parseJson, but an empty body validates as `{}` (so schema defaults apply). */
export async function parseOptionalJson<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const text = await req.text();
  if (text.trim() === "") return validate({}, schema, "body");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(422, [{ loc: ["body"], msg: "Request body must be valid JSON", type: "json_invalid" }]);
  }
  return validate(raw, schema, "body");
}

/** Parses + validates an application/x-www-form-urlencoded or multipart text body. */
export async function parseForm<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const form = await req.formData().catch(() => {
    throw new HttpError(422, [{ loc: ["body"], msg: "Expected form data", type: "form_invalid" }]);
  });
  const raw: Record<string, unknown> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") raw[k] = v;
  return validate(raw, schema, "body");
}

export function validate<S extends z.ZodType>(raw: unknown, schema: S, where: string): z.infer<S> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new HttpError(
      422,
      result.error.issues.map((i) => ({ loc: [where, ...i.path], msg: i.message, type: i.code })),
    );
  }
  return result.data;
}

export const uuidParam = z.uuid();

// --- CORS --------------------------------------------------------------------

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin");
  if (!origin || !settings.corsOrigins.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": req.headers.get("Access-Control-Request-Headers") ?? "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    // Lets the browser app read the export's filename on a cross-origin download.
    "Access-Control-Expose-Headers": "Content-Disposition",
    Vary: "Origin",
  };
}

export function preflight(req: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

export function withCors(req: Request, res: Response): Response {
  for (const [k, v] of Object.entries(corsHeaders(req))) res.headers.set(k, v);
  return res;
}

// --- Handler wrapper -----------------------------------------------------------

/** Prisma's P2002 (unique constraint), duck-typed so this module stays ORM-agnostic. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "P2002";
}

export type Handler<R extends Request = Request> = (req: R) => Response | Promise<Response>;

/** Turns thrown HttpErrors into responses, logs anything else as a 500, adds CORS. */
export function handle<R extends Request>(fn: Handler<R>): Handler<R> {
  return async (req) => {
    let res: Response;
    try {
      res = await fn(req);
    } catch (err) {
      if (err instanceof HttpError) {
        res = json({ detail: err.detail }, err.status);
      } else if (isUniqueViolation(err)) {
        // e.g. creating a product whose SKU already exists for this tenant.
        res = json({ detail: "A record with these unique fields already exists" }, 409);
      } else {
        console.error(`[http] ${req.method} ${new URL(req.url).pathname} failed:`, err);
        res = json({ detail: "Internal Server Error" }, 500);
      }
    }
    return withCors(req, res);
  };
}
