import { handle, json } from "../http";

/** GET /health -- liveness only; deliberately doesn't touch the DB. */
export const health = handle(() => json({ status: "ok" }));
