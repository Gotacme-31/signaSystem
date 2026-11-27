import type { Response } from "express";
import type { AuthedRequest } from "../middlewares/auth";
import { runOrderExpirationOnce } from "../services/order-expiration.service";
import { logUnexpectedError, safeErrorResponse } from "../lib/safe-error";

// POST /admin/jobs/expire-stale-orders/run — misma expiración que corre cada
// 6 horas, disparada a mano. Solo ADMIN (adminRouter).
export async function adminRunOrderExpiration(req: AuthedRequest, res: Response) {
  try {
    const result = await runOrderExpirationOnce(req.app.get("io"));
    return res.json(result);
  } catch (error) {
    logUnexpectedError("Error corriendo la expiración de pedidos:", error);
    const { status, body } = safeErrorResponse(error, "Error");
    return res.status(status).json(body);
  }
}
