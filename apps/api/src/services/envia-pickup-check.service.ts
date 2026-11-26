import { OrderStage, Prisma, ShipmentStatus, ShippingType } from "@prisma/client";
import type { Server as SocketServer } from "socket.io";
import { prisma } from "../lib/prisma";
import { getEnviaGuideStatus, type EnviaGuideStatus } from "../lib/envia-client";
import { markOrderDelivered, type DeliverableOrder } from "./order-delivery.service";

// Chequeo diario (ver jobs/envia-pickup-check.job.ts): para cada guía
// comprada de un pedido DELIVERY que sigue en Pedidos Activos, se le
// pregunta a Envia si la paquetería ya la recogió; si sí, el pedido se marca
// como entregado con exactamente la misma lógica que POST /orders/:id/deliver.
// No toca shippingStage (SHIPPED/RECEIVED): ese campo es de otro flujo.

export type PickupClassification = "PICKED_UP" | "NOT_PICKED_UP" | "CANCELLED" | "UNKNOWN";

const ENVIA_STATUS_ID_CREATED = 1;
const ENVIA_STATUS_ID_CANCELED = 4;

// Solo se acepta evidencia positiva de que la paquetería ya tiene la caja:
// shipped_at o delivered_at con valor. El sandbox solo produce "Created"/1 (sin
// fechas) y "Canceled"/4, así que el estatus por sí solo nunca se toma como
// "recogida": cualquier estatus distinto sin esas fechas queda como UNKNOWN y
// se registra en el log para poder revisarlo, en vez de adivinar.
export function classifyEnviaPickup(guide: EnviaGuideStatus | null): PickupClassification {
  if (!guide) return "UNKNOWN";

  const status = guide.status?.trim().toLowerCase() ?? "";
  if (guide.statusId === ENVIA_STATUS_ID_CANCELED || status === "canceled" || status === "cancelled") {
    return "CANCELLED";
  }
  if (guide.shippedAt || guide.deliveredAt) return "PICKED_UP";
  if (guide.statusId === ENVIA_STATUS_ID_CREATED || status === "created") return "NOT_PICKED_UP";
  return "UNKNOWN";
}

// Candidatos: guía PURCHASED con número de rastreo, de un pedido DELIVERY que
// todavía no está entregado y que no fue cancelado (inventario devuelto). Una
// vez DELIVERED el pedido sale solo de esta consulta, así que correr el
// chequeo dos veces no procesa nada dos veces.
export const ENVIA_PICKUP_CANDIDATE_WHERE = {
  status: ShipmentStatus.PURCHASED,
  trackingNumber: { not: null },
  order: {
    shippingType: ShippingType.DELIVERY,
    stage: { not: OrderStage.DELIVERED },
    inventoryReturnedAt: null,
  },
} satisfies Prisma.ShipmentWhereInput;

type CandidateRow = {
  id: number;
  carrier: string;
  trackingNumber: string | null;
  order: DeliverableOrder;
};

export type EnviaPickupCheckDeps = {
  prisma: {
    shipment: { findMany: (args: any) => Promise<CandidateRow[]> };
  };
  getGuideStatus: (trackingNumber: string) => Promise<EnviaGuideStatus | null>;
  markOrderDelivered: typeof markOrderDelivered;
};

function defaultDeps(): EnviaPickupCheckDeps {
  return {
    prisma: prisma as unknown as EnviaPickupCheckDeps["prisma"],
    getGuideStatus: getEnviaGuideStatus,
    markOrderDelivered,
  };
}

export type EnviaPickupCheckResult = {
  checked: number;
  delivered: number[];
  notPickedUp: number[];
  skipped: Array<{ orderId: number; classification: PickupClassification; status: string | null }>;
  errors: Array<{ orderId: number; message: string }>;
};

export async function runEnviaPickupCheck(
  io: SocketServer,
  deps: EnviaPickupCheckDeps = defaultDeps()
): Promise<EnviaPickupCheckResult> {
  const candidates = await deps.prisma.shipment.findMany({
    where: ENVIA_PICKUP_CANDIDATE_WHERE,
    orderBy: { id: "asc" },
    select: {
      id: true,
      carrier: true,
      trackingNumber: true,
      order: { select: { id: true, branchId: true, pickupBranchId: true } },
    },
  });

  const result: EnviaPickupCheckResult = {
    checked: 0,
    delivered: [],
    notPickedUp: [],
    skipped: [],
    errors: [],
  };
  const seenOrderIds = new Set<number>();

  // En serie, no en paralelo: es un chequeo diario de pocos pedidos y no hay
  // nadie esperando; así no se satura a Envia.
  for (const shipment of candidates) {
    const orderId = shipment.order.id;
    if (!shipment.trackingNumber || seenOrderIds.has(orderId)) continue;
    seenOrderIds.add(orderId);
    result.checked += 1;

    try {
      const guide = await deps.getGuideStatus(shipment.trackingNumber);
      const classification = classifyEnviaPickup(guide);

      if (classification !== "PICKED_UP") {
        if (classification === "NOT_PICKED_UP") {
          result.notPickedUp.push(orderId);
        } else {
          result.skipped.push({ orderId, classification, status: guide?.status ?? null });
          console.warn("Chequeo de recolección Envia: pedido sin cambios", {
            orderId,
            trackingNumber: shipment.trackingNumber,
            classification,
            status: guide?.status ?? null,
            statusId: guide?.statusId ?? null,
          });
        }
        continue;
      }

      await deps.markOrderDelivered(shipment.order, {
        io,
        onDelivered: async (tx) => {
          await tx.shipment.update({
            where: { id: shipment.id },
            data: { pickupConfirmedAt: new Date() },
          });
        },
      });
      result.delivered.push(orderId);
      console.log("Chequeo de recolección Envia: pedido marcado como entregado", {
        orderId,
        trackingNumber: shipment.trackingNumber,
        status: guide?.status ?? null,
        shippedAt: guide?.shippedAt ?? null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push({ orderId, message });
      console.error("Chequeo de recolección Envia: error con el pedido", {
        orderId,
        trackingNumber: shipment.trackingNumber,
        message,
      });
    }
  }

  return result;
}

// Evita dos corridas simultáneas (el horario de las 18:00 y el disparo
// manual de admin al mismo tiempo): la segunda recibe la misma corrida.
let inFlight: Promise<EnviaPickupCheckResult> | null = null;

export function runEnviaPickupCheckOnce(io: SocketServer): Promise<EnviaPickupCheckResult> {
  if (!inFlight) {
    inFlight = runEnviaPickupCheck(io).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}
