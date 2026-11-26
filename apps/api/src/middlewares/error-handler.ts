import type { ErrorRequestHandler } from "express";
import { Prisma } from "@prisma/client";
import { GENERIC_ERROR_MESSAGE } from "../lib/safe-error";

// Red de seguridad final: captura cualquier excepción que no haya sido manejada
// por los catch específicos de controllers/services. Nunca debe exponer el
// mensaje crudo de la excepción (Prisma, Node, etc.) al cliente.
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error("Error no controlado:", err instanceof Error ? err.stack ?? err.message : err);
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    console.error("Error no controlado [Prisma code:", err.code, "]");
  }

  if (res.headersSent) return;

  res.status(500).json({
    code: "INTERNAL_ERROR",
    error: GENERIC_ERROR_MESSAGE,
  });
};
