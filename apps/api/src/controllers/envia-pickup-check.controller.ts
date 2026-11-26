import type { Response } from "express";
import type { AuthedRequest } from "../middlewares/auth";
import { runEnviaPickupCheckOnce } from "../services/envia-pickup-check.service";
import { logUnexpectedError, safeErrorResponse } from "../lib/safe-error";

// POST /admin/jobs/check-envia-pickups/run — mismo chequeo que corre a las
// 18:00, disparado a mano para pruebas/operación. Solo ADMIN (adminRouter).
export async function adminRunEnviaPickupCheck(req: AuthedRequest, res: Response) {
  try {
    const result = await runEnviaPickupCheckOnce(req.app.get("io"));
    return res.json(result);
  } catch (error) {
    logUnexpectedError("Error corriendo el chequeo de recolección Envia:", error);
    const { status, body } = safeErrorResponse(error, "Error");
    return res.status(status).json(body);
  }
}
