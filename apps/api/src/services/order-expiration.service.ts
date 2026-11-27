import { OrderStage, ShippingType } from "@prisma/client";
import type { Server as SocketServer } from "socket.io";
import { prisma } from "../lib/prisma";
import { orderEvents } from "../socket/handlers/orders";

// Pedidos PICKUP que llevan más de EXPIRATION_DAYS en READY sin recogerse
// pasan a EXPIRED. Días de calendario simples (no horario de negocio).
export const EXPIRATION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function getExpirationCutoff(now: number = Date.now()): Date {
  return new Date(now - EXPIRATION_DAYS * DAY_MS);
}

export type OrderExpirationResult = {
  checked: number;
  expired: number[];
  errors: Array<{ orderId: number; message: string }>;
};

export async function expireStaleOrders(io: SocketServer | null | undefined): Promise<OrderExpirationResult> {
  const cutoff = getExpirationCutoff();
  const candidates = await prisma.order.findMany({
    where: {
      stage: OrderStage.READY,
      shippingType: ShippingType.PICKUP,
      readyAt: { not: null, lte: cutoff },
    },
    select: { id: true, branchId: true, pickupBranchId: true },
  });

  const result: OrderExpirationResult = { checked: candidates.length, expired: [], errors: [] };
  const events = io ? orderEvents(io) : null;

  for (const candidate of candidates) {
    try {
      // where compuesto: si el stage cambió entre la consulta y aquí, no hace nada.
      const { count } = await prisma.order.updateMany({
        where: { id: candidate.id, stage: OrderStage.READY },
        data: { stage: OrderStage.EXPIRED, version: { increment: 1 } },
      });
      if (count !== 1) continue;

      result.expired.push(candidate.id);
      events?.orderStatusChanged(
        candidate.id,
        "EXPIRED",
        candidate.branchId,
        candidate.pickupBranchId ?? undefined
      );
    } catch (error: any) {
      const message = error?.message ?? String(error);
      console.error(`Error expirando pedido ${candidate.id}:`, message);
      result.errors.push({ orderId: candidate.id, message });
    }
  }

  return result;
}

// Evita dos corridas simultáneas (intervalo del job y disparo manual de admin).
let inFlight: Promise<OrderExpirationResult> | null = null;

export function runOrderExpirationOnce(io: SocketServer | null | undefined): Promise<OrderExpirationResult> {
  if (!inFlight) {
    inFlight = expireStaleOrders(io).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}
