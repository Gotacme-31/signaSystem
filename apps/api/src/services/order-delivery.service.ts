import { OrderStage, Prisma } from "@prisma/client";
import type { Server as SocketServer } from "socket.io";
import { prisma } from "../lib/prisma";
import { orderEvents } from "../socket/handlers/orders";
import { assertOrderInventoryNotReturned, lockOrderForInventory } from "./inventory.service";
import { cleanupOrderFilesForDeliveredOrder } from "./order-file.service";

export type DeliverableOrder = {
  id: number;
  branchId: number;
  pickupBranchId: number;
};

export type MarkOrderDeliveredOptions = {
  io: SocketServer;
  // Corre dentro de la MISMA transacción, solo si el pedido de verdad pasó a
  // DELIVERED en esta llamada (no si ya estaba entregado). Lo usa el chequeo
  // de recolección de Envia para marcar Shipment.pickupConfirmedAt.
  onDelivered?: (tx: Prisma.TransactionClient) => Promise<void>;
};

export type OrderDeliveryDeps = {
  prisma: { $transaction: <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T> };
  cleanupFiles: (orderId: number) => Promise<unknown>;
};

function defaultDeps(): OrderDeliveryDeps {
  return {
    prisma: prisma as unknown as OrderDeliveryDeps["prisma"],
    cleanupFiles: cleanupOrderFilesForDeliveredOrder,
  };
}

// Única implementación de "marcar pedido como entregado": la usan
// POST /orders/:id/deliver (staff) y el chequeo diario de recolección de
// Envia (sin usuario). Quien llama ya validó acceso al pedido; aquí no hay
// actor que registrar (el flujo manual nunca registró uno).
export async function markOrderDelivered(
  order: DeliverableOrder,
  options: MarkOrderDeliveredOptions,
  deps: OrderDeliveryDeps = defaultDeps()
): Promise<{ alreadyDelivered: boolean }> {
  const alreadyDelivered = await deps.prisma.$transaction(async (tx) => {
    const lockedOrder = await lockOrderForInventory(tx, order.id);
    assertOrderInventoryNotReturned(lockedOrder.inventoryReturnedAt);
    if (lockedOrder.stage === OrderStage.DELIVERED) return true;
    await tx.order.update({
      where: { id: order.id },
      data: {
        stage: OrderStage.DELIVERED,
        deliveredAt: new Date(),
        version: { increment: 1 },
      },
    });
    await options.onDelivered?.(tx);
    return false;
  });

  await deps.cleanupFiles(order.id).catch((error: any) => {
    console.error("Error limpiando archivos al entregar pedido:", error?.message ?? error);
  });

  const events = orderEvents(options.io);

  events.orderDelivered(order.id, order.branchId);

  if (order.pickupBranchId && order.pickupBranchId !== order.branchId) {
    events.orderDelivered(order.id, order.pickupBranchId);
  }

  events.orderDeleted(order.id, order.branchId, order.pickupBranchId);

  return { alreadyDelivered };
}
