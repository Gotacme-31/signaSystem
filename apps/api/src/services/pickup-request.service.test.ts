import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import {
  computePickupWindow,
  listPickupGroups,
  listPickupHistory,
  MAX_PICKUP_DATE_RETRIES,
  PICKUP_ELIGIBLE_WHERE,
  requestPickupForGroup,
  type PickupRequestDeps,
} from "./pickup-request.service";
import { ShippingError } from "./shipping.service";
import {
  EnviaApiError,
  enviaErrorCode,
  getEnviaPickupCarriersMX,
  requestEnviaPickup,
  resetPickupCarriersCacheForTests,
  type EnviaPickupPayload,
} from "../lib/envia-client";

const ADMIN = { userId: 1, role: "ADMIN", branchId: 1 };
const STAFF_B1 = { userId: 2, role: "STAFF", branchId: 1 };
const COUNTER_B1 = { userId: 3, role: "COUNTER", branchId: 1 };
const MULTI_B1_B2 = { userId: 5, role: "MULTI_COUNTER", branchId: 1 };
const PRODUCTION = { userId: 4, role: "PRODUCTION", branchId: 1 };

// CDMX = UTC-6 (sin horario de verano). 2026-11-03 es martes.
const cdmx = (isoLocal: string) => new Date(`${isoLocal}-06:00`);

// ---------- Ventana ----------

test("ventana: antes de las 11:00 es hoy; a las 11:00:00 en punto ya es mañana; horario 10–18", () => {
  assert.deepEqual(computePickupWindow(cdmx("2026-11-03T08:00:00")), {
    date: "2026-11-03",
    timeFrom: 10,
    timeTo: 18,
    sameDay: true,
  });
  assert.equal(computePickupWindow(cdmx("2026-11-03T10:59:59")).date, "2026-11-03");
  assert.deepEqual(computePickupWindow(cdmx("2026-11-03T11:00:00")), {
    date: "2026-11-04",
    timeFrom: 10,
    timeTo: 18,
    sameDay: false,
  });
  assert.equal(computePickupWindow(cdmx("2026-11-03T23:59:00")).date, "2026-11-04");
  // Independiente del reloj del servidor: 16:59:59Z son las 10:59:59 en CDMX.
  assert.equal(computePickupWindow(new Date("2026-11-03T16:59:59Z")).sameDay, true);
  assert.equal(computePickupWindow(new Date("2026-11-03T17:00:00Z")).sameDay, false);
});

test("ventana: sábado y domingo se brincan al lunes (Envia los rechaza)", () => {
  // Viernes 6 antes de las 11 → viernes; después de las 11 → lunes 9.
  assert.equal(computePickupWindow(cdmx("2026-11-06T09:00:00")).date, "2026-11-06");
  assert.equal(computePickupWindow(cdmx("2026-11-06T11:00:00")).date, "2026-11-09");
  // Sábado en la mañana y domingo → lunes.
  assert.deepEqual(computePickupWindow(cdmx("2026-11-07T09:00:00")), {
    date: "2026-11-09",
    timeFrom: 10,
    timeTo: 18,
    sameDay: false,
  });
  assert.equal(computePickupWindow(cdmx("2026-11-08T15:00:00")).date, "2026-11-09");
});

// ---------- Fakes ----------

// Evaluador mínimo de los operadores que usa el where de elegibilidad
// (igualdad, null, { not }, { in } y relación anidada).
function matchesWhere(row: any, where: any): boolean {
  return Object.entries(where).every(([key, condition]: [string, any]) => {
    const value = row[key];
    if (condition === null) return value === null;
    if (typeof condition === "object" && "not" in condition) return value !== condition.not;
    if (typeof condition === "object" && "in" in condition) return condition.in.includes(value);
    if (typeof condition === "object") return value != null && matchesWhere(value, condition);
    return value === condition;
  });
}

type FakeShipment = {
  id: number;
  carrier: string;
  status: string;
  trackingNumber: string | null;
  pickupRequestId: number | null;
  packageCount: number;
  packages: Array<{ weightKg: number }>;
  order: {
    id: number;
    branchId: number;
    shippingType: string;
    stage: string;
    inventoryReturnedAt: Date | null;
    branch: { name: string };
  };
};

const BRANCH_NAMES: Record<number, string> = { 1: "Sucursal Centro", 2: "Sucursal Norte" };

function shipment(
  id: number,
  branchId: number,
  carrier: string,
  packages: number[],
  overrides: { shipment?: Partial<FakeShipment>; order?: Partial<FakeShipment["order"]> } = {}
): FakeShipment {
  return {
    id,
    carrier,
    status: "PURCHASED",
    trackingNumber: `T-${id}`,
    pickupRequestId: null,
    packageCount: packages.length,
    packages: packages.map((weightKg) => ({ weightKg })),
    ...overrides.shipment,
    order: {
      id: 1000 + id,
      branchId,
      shippingType: "DELIVERY",
      stage: "READY",
      inventoryReturnedAt: null,
      branch: { name: BRANCH_NAMES[branchId] },
      ...overrides.order,
    },
  };
}

const ORIGIN = {
  contactName: "Sucursal Centro",
  phone: "8113219177",
  street: "Av. Vasconcelos",
  exteriorNumber: "1400",
  interiorNumber: null,
  neighborhood: "Del Valle",
  city: "San Pedro Garza García",
  state: "NL",
  zipCode: "66220",
  country: "MX",
};

function buildDeps(
  shipments: FakeShipment[],
  options: {
    now?: () => Date;
    pickupCarriers?: string[] | Error;
    requestPickup?: (payload: EnviaPickupPayload) => Promise<any>;
    accessible?: Record<number, number[]>;
    history?: any[];
  } = {}
) {
  const state = {
    shipments,
    pickupRequests: [] as any[],
    pickupCalls: [] as EnviaPickupPayload[],
    historyQueries: [] as any[],
    transactions: 0,
    writesOutsideTx: 0,
  };

  const findMany = async ({ where }: any) => state.shipments.filter((row) => matchesWhere(row, where));

  const tx = {
    shipment: {
      findMany,
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of state.shipments) {
          if (where.id.in.includes(row.id)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    // Simula SELECT ... WHERE id IN (...) AND "pickupRequestId" IS NULL FOR UPDATE.
    $queryRaw: async (_strings: TemplateStringsArray, joined: { values: number[] }) =>
      state.shipments
        .filter((row) => joined.values.includes(row.id) && row.pickupRequestId === null)
        .map((row) => ({ id: row.id })),
    pickupRequest: {
      create: async ({ data }: any) => {
        const created = { id: 700 + state.pickupRequests.length, ...data };
        state.pickupRequests.push(created);
        return { id: created.id };
      },
    },
  };

  const deps: PickupRequestDeps = {
    prisma: {
      shipment: { findMany },
      // Simula where: { branchId: { in } } (o {} para ADMIN).
      pickupRequest: {
        findMany: async (args: any) => {
          state.historyQueries.push(args);
          const allowed: number[] | undefined = args.where?.branchId?.in;
          return (options.history ?? []).filter((row) => !allowed || allowed.includes(row.branchId));
        },
      },
      branch: {
        findUnique: async ({ where }: any) => ({
          id: where.id,
          name: BRANCH_NAMES[where.id],
          shippingOrigin: { ...ORIGIN },
        }),
      },
      $transaction: async (fn: any) => {
        state.transactions += 1;
        return fn(tx);
      },
    },
    getPickupCarriers: async () => {
      if (options.pickupCarriers instanceof Error) throw options.pickupCarriers;
      return options.pickupCarriers ?? ["dhl", "paquetexpress", "fedex"];
    },
    requestPickup:
      options.requestPickup ??
      (async (payload) => {
        state.pickupCalls.push(payload);
        return { envioPickupId: "4223", pickupNumber: "OR193735147", pickupDate: payload.shipment.pickup.date, pickupFee: 1 };
      }),
    getAccessibleBranchIds: async (authUser) =>
      options.accessible?.[authUser.userId] ?? (authUser.branchId ? [authUser.branchId] : []),
    now: options.now ?? (() => cdmx("2026-11-03T09:30:00")),
  };

  return { deps, state };
}

// ---------- Elegibilidad y agrupación ----------

test("elegibilidad: excluye ya solicitadas, guías canceladas, sin rastreo, pedidos entregados, PICKUP y cancelados", () => {
  const rows = [
    shipment(1, 1, "dhl", [2]),
    shipment(2, 1, "dhl", [2], { shipment: { pickupRequestId: 9 } }),
    shipment(3, 1, "dhl", [2], { shipment: { status: "CANCELLED" } }),
    shipment(4, 1, "dhl", [2], { shipment: { trackingNumber: null } }),
    shipment(5, 1, "dhl", [2], { order: { stage: "DELIVERED" } }),
    shipment(6, 1, "dhl", [2], { order: { shippingType: "PICKUP" } }),
    shipment(7, 1, "dhl", [2], { order: { inventoryReturnedAt: new Date() } }),
    shipment(8, 1, "dhl", [2], { order: { stage: "IN_PROGRESS" } }),
  ];

  assert.deepEqual(
    rows.filter((row) => matchesWhere(row, PICKUP_ELIGIBLE_WHERE)).map((row) => row.id),
    [1, 8]
  );
});

const MIXED = () => [
  shipment(1, 1, "dhl", [2, 3.5]),
  shipment(2, 1, "dhl", [1.25]),
  shipment(3, 1, "paquetexpress", [4]),
  shipment(4, 2, "dhl", [10]),
];

test("agrupación: nunca mezcla sucursales ni paqueterías; totales salen de los paquetes guardados", async () => {
  const { deps } = buildDeps(MIXED());
  const result = await listPickupGroups(ADMIN, deps);

  assert.deepEqual(
    result.branches.map((branch) => ({
      branchId: branch.branchId,
      groups: branch.groups.map((group) => [group.carrier, group.shipments.map((s) => s.shipmentId)]),
    })),
    [
      { branchId: 1, groups: [["dhl", [1, 2]], ["paquetexpress", [3]]] },
      { branchId: 2, groups: [["dhl", [4]]] },
    ]
  );

  const centroDhl = result.branches[0].groups[0];
  assert.equal(centroDhl.totalPackages, 3); // 2 cajas + 1 caja
  assert.equal(centroDhl.totalWeightKg, 6.75); // 2 + 3.5 + 1.25
  assert.deepEqual(centroDhl.shipments[0], {
    shipmentId: 1,
    orderId: 1001,
    trackingNumber: "T-1",
    packageCount: 2,
    weightKg: 5.5,
  });
  assert.deepEqual(result.window, { date: "2026-11-03", timeFrom: 10, timeTo: 18, sameDay: true });
});

test("alcance por sucursal: COUNTER solo ve la suya; MULTI_COUNTER ve las que tiene asignadas", async () => {
  const counter = await listPickupGroups(COUNTER_B1, buildDeps(MIXED()).deps);
  assert.deepEqual(counter.branches.map((branch) => branch.branchId), [1]);

  const multi = await listPickupGroups(
    MULTI_B1_B2,
    buildDeps(MIXED(), { accessible: { [MULTI_B1_B2.userId]: [1, 2] } }).deps
  );
  assert.deepEqual(multi.branches.map((branch) => branch.branchId), [1, 2]);
});

test("soporte de recolección por paquetería: sin la acción pickup → UNSUPPORTED; si Envia no responde → UNKNOWN", async () => {
  const unsupported = await listPickupGroups(ADMIN, buildDeps(MIXED(), { pickupCarriers: ["dhl"] }).deps);
  assert.deepEqual(
    unsupported.branches[0].groups.map((group) => [group.carrier, group.pickupSupport]),
    [
      ["dhl", "SUPPORTED"],
      ["paquetexpress", "UNSUPPORTED"],
    ]
  );

  const unknown = await listPickupGroups(ADMIN, buildDeps(MIXED(), { pickupCarriers: new Error("timeout") }).deps);
  assert.equal(unknown.branches[0].groups[0].pickupSupport, "UNKNOWN");
});

// ---------- Solicitud ----------

test("solicitud exitosa: UNA llamada a Envia y, en la misma transacción, PickupRequest + todas las guías ligadas", async () => {
  const { deps, state } = buildDeps(MIXED());

  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);

  assert.equal(state.transactions, 1);
  assert.equal(state.pickupCalls.length, 1);
  assert.deepEqual(state.pickupCalls[0].shipment, {
    type: 1,
    carrier: "dhl",
    pickup: {
      date: "2026-11-03",
      timeFrom: 10,
      timeTo: 18,
      totalPackages: 3,
      totalWeight: 6.75,
      trackingNumbers: ["T-1", "T-2"],
    },
  });
  assert.equal(state.pickupCalls[0].origin.postalCode, "66220");

  assert.equal(state.pickupRequests.length, 1);
  const created = state.pickupRequests[0];
  assert.equal(created.branchId, 1);
  assert.equal(created.carrier, "dhl");
  assert.equal(created.pickupTimeFrom, 10);
  assert.equal(created.pickupTimeTo, 18);
  assert.equal(created.totalPackages, 3);
  assert.equal(created.totalWeightKg.toString(), "6.75");
  assert.equal(created.envioPickupId, "4223");
  assert.equal(created.pickupNumber, "OR193735147");
  assert.equal(created.cost.toString(), "1");
  assert.equal(created.requestedById, STAFF_B1.userId);
  assert.equal(created.pickupDate.toISOString().slice(0, 10), "2026-11-03");

  // Ligadas solo las dos guías del grupo; las de otra paquetería/sucursal no.
  assert.deepEqual(
    state.shipments.map((row) => [row.id, row.pickupRequestId]),
    [
      [1, 700],
      [2, 700],
      [3, null],
      [4, null],
    ]
  );
  assert.deepEqual(result.shipmentIds, [1, 2]);
  assert.equal(result.pickupNumber, "OR193735147");
});

test("la solicitud re-consulta al enviar: una guía que dejó de ser elegible queda fuera aunque estuviera en la vista previa", async () => {
  const { deps, state } = buildDeps(MIXED());
  const preview = await listPickupGroups(STAFF_B1, deps);
  assert.deepEqual(preview.branches[0].groups[0].shipments.map((s) => s.shipmentId), [1, 2]);

  // Entre la vista previa y el clic, el pedido de la guía 2 se entregó.
  state.shipments[1].order.stage = "DELIVERED";

  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);
  assert.deepEqual(result.shipmentIds, [1]);
  assert.deepEqual(state.pickupCalls[0].shipment.pickup.trackingNumbers, ["T-1"]);
  assert.equal(state.shipments[1].pickupRequestId, null);
});

test("la fecha se recalcula al enviar: si la vista previa fue a las 10:59 y el clic a las 11:00, se pide para mañana", async () => {
  let now = cdmx("2026-11-03T10:59:00");
  const { deps, state } = buildDeps(MIXED(), { now: () => now });

  const preview = await listPickupGroups(STAFF_B1, deps);
  assert.equal(preview.window.date, "2026-11-03");

  now = cdmx("2026-11-03T11:00:00");
  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);
  assert.equal(result.window.date, "2026-11-04");
  assert.equal(state.pickupCalls[0].shipment.pickup.date, "2026-11-04");
});

test("sin guías elegibles al enviar → error claro y no se llama a Envia", async () => {
  const rows = MIXED().map((row) => ({ ...row, pickupRequestId: row.carrier === "dhl" ? 55 : null }));
  const { deps, state } = buildDeps(rows);

  await assert.rejects(
    () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps),
    (error: unknown) => error instanceof ShippingError && error.status === 409 && error.code === "NO_ELIGIBLE_SHIPMENTS"
  );
  assert.equal(state.pickupCalls.length, 0);
  assert.equal(state.pickupRequests.length, 0);
});

test("paquetería sin recolección (o sin poder verificarla) → bloqueada antes de llamar a Envia", async () => {
  const unsupported = buildDeps(MIXED(), { pickupCarriers: ["dhl"] });
  await assert.rejects(
    () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "paquetexpress" }, unsupported.deps),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.code === "PICKUP_NOT_SUPPORTED" &&
      /no permite solicitar recolección/.test(error.message)
  );
  assert.equal(unsupported.state.pickupCalls.length, 0);
  assert.equal(unsupported.state.transactions, 0);

  const unknown = buildDeps(MIXED(), { pickupCarriers: new Error("timeout") });
  await assert.rejects(
    () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, unknown.deps),
    (error: unknown) => error instanceof ShippingError && error.code === "PICKUP_SUPPORT_UNKNOWN"
  );
  assert.equal(unknown.state.pickupCalls.length, 0);
});

test("si Envia rechaza la recolección, no se escribe nada y sale el mensaje real de Envia", async () => {
  const { deps, state } = buildDeps(MIXED(), {
    requestPickup: async () => {
      throw new EnviaApiError(
        "Pickup already scheduled today, you only need 1 pickup to ship all of your packages.",
        422
      );
    },
  });

  await assert.rejects(
    () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps),
    (error: unknown) => error instanceof EnviaApiError && /Pickup already scheduled today/.test(error.message)
  );
  assert.equal(state.pickupRequests.length, 0);
  assert.ok(state.shipments.every((row) => row.pickupRequestId === null));
});

// Cuerpos reales de /ship/pickup/ del sandbox (HTTP 200 + meta: "error");
// sendToEnvia los convierte en EnviaApiError(message, 422, body).
function enviaRejection(code: number, message: string, description = "Invalid Option") {
  return new EnviaApiError(message, 422, { meta: "error", error: { code, description, message } });
}
const DAY_BLOCKED = () => enviaRejection(1139, "Cannot schedule a pickup for requested day.");

test("enviaErrorCode: lee responseBody.error.code; null si no es EnviaApiError o no trae código", () => {
  assert.equal(enviaErrorCode(DAY_BLOCKED()), 1139);
  assert.equal(enviaErrorCode(enviaRejection(1134, "Time overdue for same day pickup.")), 1134);
  assert.equal(enviaErrorCode(new EnviaApiError("Pickup already scheduled today", 422)), null);
  assert.equal(enviaErrorCode(new Error("x")), null);
});

test("1139 (la paquetería bloquea ese día): reintenta con el siguiente día hábil y guarda la fecha ACEPTADA", async () => {
  // Miércoles 25-nov 20:00 → se calcula jueves 26 (Thanksgiving) → DHL lo rechaza → viernes 27.
  const tried: string[] = [];
  const { deps, state } = buildDeps(MIXED(), {
    now: () => cdmx("2026-11-25T20:00:00"),
    requestPickup: async (payload) => {
      tried.push(payload.shipment.pickup.date);
      if (payload.shipment.pickup.date === "2026-11-26") throw DAY_BLOCKED();
      return { envioPickupId: "4387", pickupNumber: "AME261127000142", pickupDate: payload.shipment.pickup.date, pickupFee: 2 };
    },
  });

  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);

  assert.deepEqual(tried, ["2026-11-26", "2026-11-27"]);
  assert.equal(state.transactions, 1);
  assert.equal(state.pickupRequests.length, 1);
  assert.equal(state.pickupRequests[0].pickupDate.toISOString().slice(0, 10), "2026-11-27");
  assert.equal(state.pickupRequests[0].pickupNumber, "AME261127000142");
  assert.equal(result.window.date, "2026-11-27");
  assert.equal(result.window.sameDay, false);
  assert.equal(result.requestedDate, "2026-11-26");
  assert.equal(result.dateShifted, true);
  assert.deepEqual(result.rejectedDates, ["2026-11-26"]);
  assert.deepEqual(
    state.shipments.filter((row) => row.pickupRequestId === 700).map((row) => row.id),
    [1, 2]
  );
});

test("1139 en viernes: el reintento brinca el fin de semana al lunes", async () => {
  const tried: string[] = [];
  const { deps, state } = buildDeps(MIXED(), {
    now: () => cdmx("2026-11-27T09:00:00"),
    requestPickup: async (payload) => {
      tried.push(payload.shipment.pickup.date);
      if (payload.shipment.pickup.date === "2026-11-27") throw DAY_BLOCKED();
      return { envioPickupId: "1", pickupNumber: "P-1", pickupDate: payload.shipment.pickup.date, pickupFee: 1 };
    },
  });

  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);
  assert.deepEqual(tried, ["2026-11-27", "2026-11-30"]);
  assert.equal(state.pickupRequests[0].pickupDate.toISOString().slice(0, 10), "2026-11-30");
  assert.equal(result.requestedDate, "2026-11-27");
  assert.equal(result.window.sameDay, false);
});

test("sin reintento: un rechazo con otro código (o sin código) falla de inmediato como antes", async () => {
  const cases = [
    new EnviaApiError("Pickup already scheduled today, you only need 1 pickup to ship all of your packages.", 422),
    enviaRejection(1134, "Time overdue for same day pickup."),
    enviaRejection(1300, "PICKUPDATE.TOO.FAR - Pickup Date too far in future.", "External dependency failed"),
  ];
  for (const rejection of cases) {
    let calls = 0;
    const { deps, state } = buildDeps(MIXED(), {
      requestPickup: async () => {
        calls += 1;
        throw rejection;
      },
    });
    await assert.rejects(
      () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps),
      (error: unknown) => error === rejection
    );
    assert.equal(calls, 1, rejection.message);
    assert.equal(state.pickupRequests.length, 0);
    assert.ok(state.shipments.every((row) => row.pickupRequestId === null));
  }
});

test("1139 en todos los intentos: 1 + MAX_PICKUP_DATE_RETRIES llamadas, sale el error real de Envia y no se escribe nada", async () => {
  const tried: string[] = [];
  const { deps, state } = buildDeps(MIXED(), {
    now: () => cdmx("2026-11-25T20:00:00"),
    requestPickup: async (payload) => {
      tried.push(payload.shipment.pickup.date);
      throw DAY_BLOCKED();
    },
  });

  await assert.rejects(
    () => requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps),
    (error: unknown) =>
      error instanceof EnviaApiError &&
      enviaErrorCode(error) === 1139 &&
      /Cannot schedule a pickup for requested day/.test(error.message)
  );
  assert.equal(MAX_PICKUP_DATE_RETRIES, 3);
  assert.deepEqual(tried, ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"]);
  assert.equal(state.pickupRequests.length, 0);
  assert.ok(state.shipments.every((row) => row.pickupRequestId === null));
});

test("la primera fecha aceptada no cambia nada: requestedDate = window.date y dateShifted false", async () => {
  const { deps } = buildDeps(MIXED());
  const result = await requestPickupForGroup(STAFF_B1, { branchId: 1, carrier: "dhl" }, deps);
  assert.equal(result.requestedDate, "2026-11-03");
  assert.equal(result.window.date, "2026-11-03");
  assert.equal(result.dateShifted, false);
  assert.deepEqual(result.rejectedDates, []);
});

test("roles y sucursal: COUNTER sí puede; PRODUCTION no; nadie pide recolección de una sucursal ajena", async () => {
  const counter = buildDeps(MIXED());
  const ok = await requestPickupForGroup(COUNTER_B1, { branchId: 1, carrier: "dhl" }, counter.deps);
  assert.deepEqual(ok.shipmentIds, [1, 2]);

  for (const call of [
    () => listPickupGroups(PRODUCTION, buildDeps(MIXED()).deps),
    () => requestPickupForGroup(PRODUCTION, { branchId: 1, carrier: "dhl" }, buildDeps(MIXED()).deps),
  ]) {
    await assert.rejects(call, (error: unknown) => error instanceof ShippingError && error.status === 403);
  }

  const foreign = buildDeps(MIXED());
  await assert.rejects(
    () => requestPickupForGroup(COUNTER_B1, { branchId: 2, carrier: "dhl" }, foreign.deps),
    (error: unknown) => error instanceof ShippingError && error.status === 403
  );
  assert.equal(foreign.state.pickupCalls.length, 0);
});

// ---------- Cliente de Envia (formas reales del sandbox) ----------

async function withFetch(handler: (url: string, init?: RequestInit) => unknown, fn: () => Promise<void>) {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  process.env.ENVIA_API_BASE_URL = "https://api-test.envia.com/";
  process.env.ENVIA_API_TOKEN = "test-token";
  delete process.env.ENVIA_QUERIES_BASE_URL;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    new Response(JSON.stringify(handler(String(url), init)), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  }
}

test("getEnviaPickupCarriersMX: lee carrier-action?country_code=MX, solo cuenta la acción pickup, y cachea 1 hora", async () => {
  resetPickupCarriersCacheForTests();
  const calls: string[] = [];
  await withFetch(
    (url) => {
      calls.push(url);
      return {
        data: [
          { id: 2, name: "dhl", country_code: "MX", action_id: 1, action_name: "rate" },
          { id: 2, name: "dhl", country_code: "MX", action_id: 3, action_name: "pickup" },
          { id: 4, name: "paquetexpress", country_code: "MX", action_id: 3, action_name: "pickup" },
          { id: 138, name: "tresGuerras", country_code: "MX", action_id: 23, action_name: "pickup_mandatory" },
        ],
      };
    },
    async () => {
      const now = Date.now();
      assert.deepEqual(await getEnviaPickupCarriersMX(now), ["dhl", "paquetexpress"]);
      assert.deepEqual(await getEnviaPickupCarriersMX(now + 59 * 60 * 1000), ["dhl", "paquetexpress"]);
      assert.equal(calls.length, 1);
      assert.equal(calls[0], "https://queries.test.envia.com/carrier-action?country_code=MX");
      await getEnviaPickupCarriersMX(now + 61 * 60 * 1000);
      assert.equal(calls.length, 2);
    }
  );
  resetPickupCarriersCacheForTests();
});

test("requestEnviaPickup: POST /ship/pickup/ y lee id, pickupNumber y pickupFee de la respuesta real", async () => {
  let sent: { url: string; body: any } | null = null;
  await withFetch(
    (url, init) => {
      sent = { url, body: JSON.parse(String(init?.body)) };
      // Respuesta real del sandbox (Paquetexpress, 2 guías), sin "origin".
      return {
        meta: "pickup",
        data: [
          {
            id: 4223,
            carrier: "paquetexpress",
            pickupNumber: "OR193735147",
            pickupDate: "2026-11-04",
            pickupTimeFrom: "10",
            pickupTimeTo: "18",
            pickupFee: 1,
          },
        ],
      };
    },
    async () => {
      const confirmation = await requestEnviaPickup({
        origin: { name: "x", phone: "1", street: "s", city: "c", state: "NL", country: "MX", postalCode: "66220" },
        shipment: {
          type: 1,
          carrier: "paquetexpress",
          pickup: {
            date: "2026-11-04",
            timeFrom: 10,
            timeTo: 18,
            totalPackages: 2,
            totalWeight: 2,
            trackingNumbers: ["19168684891", "19168684892"],
          },
        },
      });
      assert.deepEqual(confirmation, {
        envioPickupId: "4223",
        pickupNumber: "OR193735147",
        pickupDate: "2026-11-04",
        pickupFee: 1,
      });
    }
  );
  assert.equal(sent!.url, "https://api-test.envia.com/ship/pickup/");
  assert.deepEqual(sent!.body.shipment.pickup.trackingNumbers, ["19168684891", "19168684892"]);
});

// ---------- HTTP: gate de roles ----------

// ---------- Historial ----------

// Como lo regresa Prisma: pickupDate (@db.Date) a medianoche UTC, decimales como string.
function historyRow(id: number, branchId: number, date: string, carrier = "dhl", shipments: any[] = []) {
  return {
    id,
    branchId,
    carrier,
    pickupDate: new Date(`${date}T00:00:00.000Z`),
    pickupTimeFrom: 10,
    pickupTimeTo: 18,
    totalPackages: shipments.reduce((sum, s) => sum + s.packageCount, 0),
    totalWeightKg: "12",
    pickupNumber: `P-${id}`,
    cost: id % 2 === 0 ? "2" : null,
    requestedAt: new Date("2026-11-20T15:00:00.000Z"),
    branch: { name: BRANCH_NAMES[branchId] },
    shipments,
  };
}

const HISTORY = () => [
  historyRow(1, 1, "2026-11-24"), // ayer → pasada
  historyRow(2, 1, "2026-11-25", "dhl", [
    { id: 11, trackingNumber: "9309169833", packageCount: 3, packages: [{ weightKg: "1" }, { weightKg: "3" }, { weightKg: "2" }], order: { id: 54836 } },
    { id: 12, trackingNumber: "9309170452", packageCount: 2, packages: [{ weightKg: "2" }, { weightKg: "4" }], order: { id: 54838 } },
  ]), // hoy → programada
  historyRow(3, 1, "2026-11-27", "fedex"), // futura → programada
  historyRow(4, 1, "2026-11-10"), // pasada más antigua
  historyRow(5, 2, "2026-11-26"), // otra sucursal, futura
  historyRow(6, 2, "2026-11-02"), // otra sucursal, pasada
];

test("historial: hoy (en CDMX) cuenta como programada; ayer ya es pasada — también en la frontera de medianoche", async () => {
  // 23:59 del 25 en CDMX = 05:59Z del 26: si el día se leyera mal, la del 25 caería en pasadas.
  for (const now of [cdmx("2026-11-25T00:00:00"), cdmx("2026-11-25T23:59:00")]) {
    const { deps } = buildDeps([], { now: () => now, history: HISTORY() });
    const result = await listPickupHistory(STAFF_B1, deps);
    assert.equal(result.today, "2026-11-25");
    const b1Scheduled = result.scheduled.find((b) => b.branchId === 1)!;
    const b1Past = result.past.find((b) => b.branchId === 1)!;
    assert.deepEqual(b1Scheduled.pickups.map((p) => p.pickupRequestId), [2, 3], "programadas: la más próxima primero");
    assert.deepEqual(b1Past.pickups.map((p) => p.pickupRequestId), [1, 4], "pasadas: la más reciente primero");
    const todayEntry = b1Scheduled.pickups[0];
    assert.equal(todayEntry.status, "SCHEDULED");
    assert.deepEqual(todayEntry.window, { date: "2026-11-25", timeFrom: 10, timeTo: 18, sameDay: true });
    assert.equal(b1Past.pickups[0].status, "PAST");
  }

  // Al día siguiente, la de hoy pasa a pasadas.
  const { deps } = buildDeps([], { now: () => cdmx("2026-11-26T00:00:00"), history: HISTORY() });
  const next = await listPickupHistory(STAFF_B1, deps);
  assert.deepEqual(next.past[0].pickups.map((p) => p.pickupRequestId), [2, 1, 4]);
});

test("historial: cada recolección trae sus guías (pedido, guía, paquetes, peso sumado de sus cajas)", async () => {
  const { deps } = buildDeps([], { now: () => cdmx("2026-11-25T09:00:00"), history: HISTORY() });
  const result = await listPickupHistory(STAFF_B1, deps);
  const entry = result.scheduled[0].pickups.find((p) => p.pickupRequestId === 2)!;
  assert.deepEqual(entry.shipments, [
    { shipmentId: 11, orderId: 54836, trackingNumber: "9309169833", packageCount: 3, weightKg: 6 },
    { shipmentId: 12, orderId: 54838, trackingNumber: "9309170452", packageCount: 2, weightKg: 6 },
  ]);
  assert.equal(entry.pickupNumber, "P-2");
  assert.equal(entry.cost, 2);
  assert.equal(entry.totalPackages, 5);
  assert.equal(entry.totalWeightKg, 12);
  assert.equal(entry.branchName, BRANCH_NAMES[1]);
  assert.equal(result.scheduled[0].pickups.find((p) => p.pickupRequestId === 3)!.cost, null);
  assert.deepEqual(result.scheduled[0].pickups.find((p) => p.pickupRequestId === 3)!.shipments, []);
});

test("historial por sucursal: COUNTER solo ve la suya; ADMIN ve todas, agrupadas por sucursal", async () => {
  const counter = buildDeps([], { now: () => cdmx("2026-11-25T09:00:00"), history: HISTORY() });
  const own = await listPickupHistory(COUNTER_B1, counter.deps);
  assert.deepEqual(counter.state.historyQueries[0].where, { branchId: { in: [1] } });
  assert.deepEqual(own.scheduled.map((b) => b.branchId), [1]);
  assert.deepEqual(own.past.map((b) => b.branchId), [1]);

  const admin = buildDeps([], { now: () => cdmx("2026-11-25T09:00:00"), history: HISTORY() });
  const all = await listPickupHistory(ADMIN, admin.deps);
  assert.deepEqual(admin.state.historyQueries[0].where, {});
  const byName = [1, 2].sort((a, b) => BRANCH_NAMES[a].localeCompare(BRANCH_NAMES[b]));
  assert.deepEqual(all.scheduled.map((b) => b.branchId), byName);
  assert.deepEqual(all.past.map((b) => b.branchId), byName);
  const b2 = all.scheduled.find((b) => b.branchId === 2)!;
  assert.equal(b2.branchName, BRANCH_NAMES[2]);
  assert.deepEqual(b2.pickups.map((p) => p.pickupRequestId), [5]);
  // Nunca mezcla: cada tarjeta está bajo su propia sucursal.
  for (const branch of [...all.scheduled, ...all.past]) {
    assert.ok(branch.pickups.every((p) => p.branchId === branch.branchId));
  }

  await assert.rejects(
    () => listPickupHistory(PRODUCTION, buildDeps([], { history: HISTORY() }).deps),
    (error: unknown) => error instanceof ShippingError && error.status === 403
  );
});

test("historial vacío: listas vacías, no error", async () => {
  const { deps } = buildDeps([], { now: () => cdmx("2026-11-25T09:00:00") });
  assert.deepEqual(await listPickupHistory(STAFF_B1, deps), { today: "2026-11-25", scheduled: [], past: [] });
});

test("GET /shipping/pickups: sin token 401, PRODUCTION 403, COUNTER 200", async () => {
  const { prisma } = await import("../lib/prisma");
  const { shippingDraftRouter } = await import("../routes/shipping.routes");
  const secret = process.env.JWT_SECRET || "tu-secreto-super-seguro";

  const roles: Record<number, string> = { 3: "COUNTER", 4: "PRODUCTION" };
  const anyPrisma = prisma as any;
  const originalUserFind = anyPrisma.user.findUnique;
  const originalShipmentFindMany = anyPrisma.shipment.findMany;
  anyPrisma.user.findUnique = async ({ where }: any) =>
    roles[where.id]
      ? { id: where.id, username: `u${where.id}`, role: roles[where.id], branchId: 1, isActive: true, branchAccesses: [] }
      : null;
  anyPrisma.shipment.findMany = async () => [];

  const app = express();
  app.use(express.json());
  app.use("/shipping", shippingDraftRouter);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/shipping/pickups`;
  const call = (userId?: number) =>
    fetch(url, { headers: userId ? { Authorization: `Bearer ${jwt.sign({ userId }, secret)}` } : {} });

  try {
    assert.equal((await call()).status, 401);
    assert.equal((await call(4)).status, 403);
    const ok = await call(3);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.deepEqual(body.branches, []);
    assert.equal(typeof body.window.date, "string");
  } finally {
    server.close();
    anyPrisma.user.findUnique = originalUserFind;
    anyPrisma.shipment.findMany = originalShipmentFindMany;
  }
});

test("GET /shipping/pickups/history: sin token 401, PRODUCTION 403, COUNTER 200", async () => {
  const { prisma } = await import("../lib/prisma");
  const { shippingDraftRouter } = await import("../routes/shipping.routes");
  const secret = process.env.JWT_SECRET || "tu-secreto-super-seguro";

  const roles: Record<number, string> = { 3: "COUNTER", 4: "PRODUCTION" };
  const anyPrisma = prisma as any;
  const originalUserFind = anyPrisma.user.findUnique;
  const originalPickupFindMany = anyPrisma.pickupRequest.findMany;
  anyPrisma.user.findUnique = async ({ where }: any) =>
    roles[where.id]
      ? { id: where.id, username: `u${where.id}`, role: roles[where.id], branchId: 1, isActive: true, branchAccesses: [] }
      : null;
  anyPrisma.pickupRequest.findMany = async () => [];

  const app = express();
  app.use(express.json());
  app.use("/shipping", shippingDraftRouter);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/shipping/pickups/history`;
  const call = (userId?: number) =>
    fetch(url, { headers: userId ? { Authorization: `Bearer ${jwt.sign({ userId }, secret)}` } : {} });

  try {
    assert.equal((await call()).status, 401);
    assert.equal((await call(4)).status, 403);
    const ok = await call(3);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.deepEqual(body.scheduled, []);
    assert.deepEqual(body.past, []);
    assert.equal(typeof body.today, "string");
  } finally {
    server.close();
    anyPrisma.user.findUnique = originalUserFind;
    anyPrisma.pickupRequest.findMany = originalPickupFindMany;
  }
});
