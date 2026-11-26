import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import {
  classifyEnviaPickup,
  ENVIA_PICKUP_CANDIDATE_WHERE,
  runEnviaPickupCheck,
  type EnviaPickupCheckDeps,
} from "./envia-pickup-check.service";
import { markOrderDelivered, type OrderDeliveryDeps } from "./order-delivery.service";
import { getEnviaGuideStatus, type EnviaGuideStatus } from "../lib/envia-client";
import { msUntilNextRun } from "../jobs/envia-pickup-check.job";

const fakeIo = () => {
  const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
  const io = {
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => {
        emitted.push({ room, event, payload });
        return true;
      },
    }),
  } as any;
  return { io, emitted };
};

const guide = (overrides: Partial<EnviaGuideStatus>): EnviaGuideStatus => ({
  trackingNumber: "8591703875",
  status: "Created",
  statusId: 1,
  shippedAt: null,
  deliveredAt: null,
  ...overrides,
});

// ---------- Candidatos ----------

// Evaluador mínimo de los operadores que usa ENVIA_PICKUP_CANDIDATE_WHERE
// (igualdad, { not }, null y relación anidada), para probar el filtro contra
// filas de ejemplo sin base de datos.
function matchesWhere(row: any, where: any): boolean {
  return Object.entries(where).every(([key, condition]: [string, any]) => {
    const value = row[key];
    if (condition === null) return value === null;
    if (typeof condition === "object" && "not" in condition) return value !== condition.not;
    if (typeof condition === "object") return value != null && matchesWhere(value, condition);
    return value === condition;
  });
}

test("candidatos: solo guías PURCHASED con rastreo de pedidos DELIVERY no entregados ni cancelados", async () => {
  const base = {
    status: "PURCHASED",
    trackingNumber: "T-OK",
    order: { shippingType: "DELIVERY", stage: "READY", inventoryReturnedAt: null },
  };
  const rows = [
    { name: "delivery listo", ...base },
    { name: "delivery en proceso", ...base, order: { ...base.order, stage: "IN_PROGRESS" } },
    { name: "pickup", ...base, order: { ...base.order, shippingType: "PICKUP" } },
    { name: "ya entregado", ...base, order: { ...base.order, stage: "DELIVERED" } },
    { name: "guía cancelada", ...base, status: "CANCELLED" },
    { name: "sin rastreo", ...base, trackingNumber: null },
    { name: "pedido cancelado", ...base, order: { ...base.order, inventoryReturnedAt: new Date() } },
  ];

  assert.deepEqual(
    rows.filter((row) => matchesWhere(row, ENVIA_PICKUP_CANDIDATE_WHERE)).map((row) => row.name),
    ["delivery listo", "delivery en proceso"]
  );

  // Y la consulta real usa exactamente ese filtro.
  let receivedWhere: unknown = null;
  await runEnviaPickupCheck(fakeIo().io, {
    prisma: {
      shipment: {
        findMany: async (args: any) => {
          receivedWhere = args.where;
          return [];
        },
      },
    },
    getGuideStatus: async () => null,
    markOrderDelivered: async () => ({ alreadyDelivered: false }),
  });
  assert.equal(receivedWhere, ENVIA_PICKUP_CANDIDATE_WHERE);
});

// ---------- Clasificación (formas reales del sandbox) ----------

test("clasificación: Created/1 sin fechas → no recogida; Canceled/4 → cancelada; shipped_at o delivered_at → recogida", () => {
  assert.equal(classifyEnviaPickup(guide({})), "NOT_PICKED_UP");
  assert.equal(classifyEnviaPickup(guide({ status: "Canceled", statusId: 4 })), "CANCELLED");
  assert.equal(
    classifyEnviaPickup(guide({ status: "Shipped", statusId: 2, shippedAt: "2026-11-04 10:12:00" })),
    "PICKED_UP"
  );
  assert.equal(
    classifyEnviaPickup(guide({ status: "Delivered", statusId: 3, deliveredAt: "2026-11-05 13:00:00" })),
    "PICKED_UP"
  );
});

test("clasificación: nunca adivina — estatus desconocido sin fechas, guía no encontrada o cancelada con fecha no cuentan como recogida", () => {
  assert.equal(classifyEnviaPickup(guide({ status: "Exception", statusId: 9 })), "UNKNOWN");
  assert.equal(classifyEnviaPickup(guide({ status: null, statusId: null })), "UNKNOWN");
  assert.equal(classifyEnviaPickup(null), "UNKNOWN");
  assert.equal(
    classifyEnviaPickup(guide({ status: "Canceled", statusId: 4, shippedAt: "2026-11-04 10:00:00" })),
    "CANCELLED"
  );
});

test("getEnviaGuideStatus: usa queries.test.envia.com y lee la respuesta real del sandbox", async () => {
  const originalFetch = globalThis.fetch;
  const originalBase = process.env.ENVIA_API_BASE_URL;
  const originalQueries = process.env.ENVIA_QUERIES_BASE_URL;
  const originalToken = process.env.ENVIA_API_TOKEN;
  process.env.ENVIA_API_BASE_URL = "https://api-test.envia.com/";
  delete process.env.ENVIA_QUERIES_BASE_URL;
  process.env.ENVIA_API_TOKEN = "test-token";

  const calls: string[] = [];
  // Recorte de la respuesta real de GET /guide/8591703875 (guía recién comprada).
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({
        data: [
          {
            id: 186780,
            tracking_number: "8591703875",
            status: "Created",
            status_id: 1,
            name: "dhl",
            created_at: "2026-11-03 20:01:51",
            shipped_at: null,
            delivered_at: null,
            pickup: 0,
            track_history: [],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const result = await getEnviaGuideStatus("8591703875");
    assert.deepEqual(calls, ["https://queries.test.envia.com/guide/8591703875"]);
    assert.deepEqual(result, {
      trackingNumber: "8591703875",
      status: "Created",
      statusId: 1,
      shippedAt: null,
      deliveredAt: null,
    });
    assert.equal(classifyEnviaPickup(result), "NOT_PICKED_UP");
  } finally {
    globalThis.fetch = originalFetch;
    process.env.ENVIA_API_BASE_URL = originalBase;
    process.env.ENVIA_API_TOKEN = originalToken;
    if (originalQueries === undefined) delete process.env.ENVIA_QUERIES_BASE_URL;
    else process.env.ENVIA_QUERIES_BASE_URL = originalQueries;
  }
});

// ---------- Corrida del chequeo ----------

function candidate(shipmentId: number, orderId: number, trackingNumber: string) {
  return {
    id: shipmentId,
    carrier: "dhl",
    trackingNumber,
    order: { id: orderId, branchId: 1, pickupBranchId: 1 },
  };
}

test("solo los pedidos recogidos se marcan entregados; los demás no se tocan", async () => {
  const delivered: Array<{ orderId: number; hasOnDelivered: boolean }> = [];
  const statuses: Record<string, EnviaGuideStatus | null> = {
    "T-PICKED": guide({ trackingNumber: "T-PICKED", status: "Shipped", statusId: 2, shippedAt: "2026-11-04 10:00:00" }),
    "T-CREATED": guide({ trackingNumber: "T-CREATED" }),
    "T-CANCELED": guide({ trackingNumber: "T-CANCELED", status: "Canceled", statusId: 4 }),
    "T-WEIRD": guide({ trackingNumber: "T-WEIRD", status: "Exception", statusId: 9 }),
    "T-MISSING": null,
  };

  const deps: EnviaPickupCheckDeps = {
    prisma: {
      shipment: {
        findMany: async () =>
          Object.keys(statuses).map((trackingNumber, index) => candidate(100 + index, 10 + index, trackingNumber)),
      },
    },
    getGuideStatus: async (trackingNumber) => statuses[trackingNumber],
    markOrderDelivered: async (order, options) => {
      delivered.push({ orderId: order.id, hasOnDelivered: typeof options.onDelivered === "function" });
      return { alreadyDelivered: false };
    },
  };

  const result = await runEnviaPickupCheck(fakeIo().io, deps);

  assert.deepEqual(delivered, [{ orderId: 10, hasOnDelivered: true }]);
  assert.equal(result.checked, 5);
  assert.deepEqual(result.delivered, [10]);
  assert.deepEqual(result.notPickedUp, [11]);
  assert.deepEqual(
    result.skipped.map((entry) => [entry.orderId, entry.classification]),
    [
      [12, "CANCELLED"],
      [13, "UNKNOWN"],
      [14, "UNKNOWN"],
    ]
  );
  assert.deepEqual(result.errors, []);
});

test("si la llamada a Envia de un pedido truena, los demás pedidos se siguen procesando", async () => {
  const delivered: number[] = [];
  const deps: EnviaPickupCheckDeps = {
    prisma: {
      shipment: {
        findMany: async () => [candidate(1, 21, "T-A"), candidate(2, 22, "T-BOOM"), candidate(3, 23, "T-C")],
      },
    },
    getGuideStatus: async (trackingNumber) => {
      if (trackingNumber === "T-BOOM") throw new Error("Envia.com respondió 500");
      return guide({ trackingNumber, status: "Shipped", statusId: 2, shippedAt: "2026-11-04 10:00:00" });
    },
    markOrderDelivered: async (order) => {
      delivered.push(order.id);
      return { alreadyDelivered: false };
    },
  };

  const result = await runEnviaPickupCheck(fakeIo().io, deps);

  assert.deepEqual(delivered, [21, 23]);
  assert.deepEqual(result.errors, [{ orderId: 22, message: "Envia.com respondió 500" }]);
});

test("si marcar entregado truena para un pedido (p. ej. inventario devuelto), se registra y se sigue con el resto", async () => {
  const delivered: number[] = [];
  const result = await runEnviaPickupCheck(fakeIo().io, {
    prisma: { shipment: { findMany: async () => [candidate(1, 31, "T-A"), candidate(2, 32, "T-B")] } },
    getGuideStatus: async (trackingNumber) =>
      guide({ trackingNumber, status: "Shipped", statusId: 2, shippedAt: "2026-11-04 10:00:00" }),
    markOrderDelivered: async (order) => {
      if (order.id === 31) throw new Error("El pedido fue cancelado y su inventario ya fue devuelto.");
      delivered.push(order.id);
      return { alreadyDelivered: false };
    },
  });

  assert.deepEqual(delivered, [32]);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].orderId, 31);
});

// ---------- markOrderDelivered: una sola implementación ----------

function deliveryDeps(stage: string) {
  const writes: Array<{ model: string; where: unknown; data: any }> = [];
  const cleaned: number[] = [];
  const tx: any = {
    $queryRaw: async () => [
      { id: 501, version: 3, inventoryReturnedAt: null, stage, shippingType: "DELIVERY" },
    ],
    order: {
      update: async ({ where, data }: any) => {
        writes.push({ model: "order", where, data });
        return {};
      },
    },
    shipment: {
      update: async ({ where, data }: any) => {
        writes.push({ model: "shipment", where, data });
        return {};
      },
    },
  };
  const deps: OrderDeliveryDeps = {
    prisma: { $transaction: (fn) => fn(tx) },
    cleanupFiles: async (orderId) => {
      cleaned.push(orderId);
    },
  };
  return { deps, writes, cleaned };
}

const ORDER = { id: 501, branchId: 1, pickupBranchId: 2 };

test("markOrderDelivered da el mismo resultado llamado desde POST /deliver o desde el chequeo de Envia", async () => {
  // Como lo llama el endpoint (order.controller markDelivered).
  const http = deliveryDeps("READY");
  const httpIo = fakeIo();
  await markOrderDelivered(ORDER, { io: httpIo.io }, http.deps);

  // Como lo llama el chequeo (con onDelivered para la auditoría).
  const job = deliveryDeps("READY");
  const jobIo = fakeIo();
  await markOrderDelivered(
    ORDER,
    {
      io: jobIo.io,
      onDelivered: async (tx) => {
        await tx.shipment.update({ where: { id: 77 }, data: { pickupConfirmedAt: new Date() } });
      },
    },
    job.deps
  );

  const orderWrite = (writes: typeof http.writes) => {
    const write = writes.find((entry) => entry.model === "order")!;
    const { deliveredAt, ...rest } = write.data;
    assert.ok(deliveredAt instanceof Date);
    return { where: write.where, data: rest };
  };

  assert.deepEqual(orderWrite(job.writes), orderWrite(http.writes));
  assert.deepEqual(orderWrite(http.writes), {
    where: { id: 501 },
    data: { stage: "DELIVERED", version: { increment: 1 } },
  });
  assert.deepEqual(jobIo.emitted, httpIo.emitted);
  const emittedKeys = new Set(httpIo.emitted.map((entry) => `${entry.room}:${entry.event}`));
  for (const key of [
    "branch:1:order:delivered",
    "branch:2:order:delivered",
    "branch:1:order:deleted",
    "branch:2:order:deleted",
  ]) {
    assert.ok(emittedKeys.has(key), `falta el evento ${key}`);
  }
  assert.deepEqual(http.cleaned, [501]);
  assert.deepEqual(job.cleaned, [501]);

  // Lo único extra del chequeo es la marca de auditoría en la guía.
  assert.equal(http.writes.some((entry) => entry.model === "shipment"), false);
  const audit = job.writes.find((entry) => entry.model === "shipment")!;
  assert.deepEqual(audit.where, { id: 77 });
  assert.ok(audit.data.pickupConfirmedAt instanceof Date);
});

test("markOrderDelivered sobre un pedido ya entregado no vuelve a escribir ni corre onDelivered", async () => {
  const { deps, writes } = deliveryDeps("DELIVERED");
  let onDeliveredCalls = 0;
  const result = await markOrderDelivered(
    ORDER,
    {
      io: fakeIo().io,
      onDelivered: async () => {
        onDeliveredCalls += 1;
      },
    },
    deps
  );

  assert.deepEqual(result, { alreadyDelivered: true });
  assert.deepEqual(writes, []);
  assert.equal(onDeliveredCalls, 0);
});

test("fuente: POST /deliver y el chequeo de Envia usan markOrderDelivered; el controller ya no tiene su propia copia", () => {
  const controller = readFileSync(resolve(__dirname, "../controllers/order.controller.ts"), "utf8");
  const body = controller.slice(
    controller.indexOf("export async function markDelivered("),
    controller.indexOf("export async function markReceived(")
  );
  assert.match(body, /await markOrderDelivered\(order, \{ io: req\.app\.get\("io"\) \}\)/);
  assert.doesNotMatch(body, /stage: OrderStage\.DELIVERED/);
  assert.doesNotMatch(body, /cleanupOrderFilesForDeliveredOrder/);

  const job = readFileSync(resolve(__dirname, "./envia-pickup-check.service.ts"), "utf8");
  assert.match(job, /deps\.markOrderDelivered\(shipment\.order,/);
  assert.doesNotMatch(job, /stage: OrderStage\.DELIVERED/);
  // Nunca escribe shippingStage (ese campo es del flujo de devolución de inventario).
  assert.doesNotMatch(job, /shippingStage\s*:/);

  // El timer solo se registra desde el arranque real del servidor.
  const index = readFileSync(resolve(__dirname, "../index.ts"), "utf8");
  assert.match(index, /startEnviaPickupCheckJob\(io\)/);
});

// ---------- Horario ----------

test("msUntilNextRun calcula las próximas 18:00 en hora de Ciudad de México (UTC-6)", () => {
  const HOUR = 60 * 60 * 1000;
  // 17:00 CDMX → falta 1 hora.
  assert.equal(msUntilNextRun(new Date("2026-11-03T23:00:00.000Z")), HOUR);
  // 18:30 CDMX → mañana a las 18:00 (23.5 h).
  assert.equal(msUntilNextRun(new Date("2026-11-04T00:30:00.000Z")), 23.5 * HOUR);
  // Exactamente 18:00 → la siguiente es en 24 h (no corre dos veces seguidas).
  assert.equal(msUntilNextRun(new Date("2026-11-04T00:00:00.000Z")), 24 * HOUR);
  // 06:00 CDMX → 12 horas.
  assert.equal(msUntilNextRun(new Date("2026-11-03T12:00:00.000Z")), 12 * HOUR);
});

// ---------- Disparo manual: solo ADMIN ----------

test("POST /admin/jobs/check-envia-pickups/run: sin token 401, COUNTER 403, ADMIN corre el chequeo", async () => {
  const { prisma } = await import("../lib/prisma");
  const adminRouter = (await import("../routes/admin.routes")).default;
  // Mismo secreto que capturó middlewares/auth al cargarse.
  const secret = process.env.JWT_SECRET || "tu-secreto-super-seguro";

  const users: Record<number, { role: string }> = { 1: { role: "ADMIN" }, 3: { role: "COUNTER" } };
  const anyPrisma = prisma as any;
  const originalUserFind = anyPrisma.user.findUnique;
  const originalShipmentFindMany = anyPrisma.shipment.findMany;
  let jobQueries = 0;
  anyPrisma.user.findUnique = async ({ where }: any) =>
    users[where.id]
      ? { id: where.id, username: `u${where.id}`, role: users[where.id].role, branchId: 1, isActive: true, branchAccesses: [] }
      : null;
  anyPrisma.shipment.findMany = async () => {
    jobQueries += 1;
    return [];
  };

  const app = express();
  app.use(express.json());
  app.set("io", fakeIo().io);
  app.use("/admin", adminRouter);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/jobs/check-envia-pickups/run`;
  const call = (userId?: number) =>
    fetch(url, {
      method: "POST",
      headers: userId ? { Authorization: `Bearer ${jwt.sign({ userId }, secret)}` } : {},
    });

  try {
    assert.equal((await call()).status, 401);
    assert.equal((await call(3)).status, 403);
    assert.equal(jobQueries, 0);

    const ok = await call(1);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { checked: 0, delivered: [], notPickedUp: [], skipped: [], errors: [] });
    assert.equal(jobQueries, 1);
  } finally {
    server.close();
    anyPrisma.user.findUnique = originalUserFind;
    anyPrisma.shipment.findMany = originalShipmentFindMany;
  }
});
