import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import {
  buyShipmentForOrder,
  cancelKnownEnviaShipment,
  cancelShipmentForOrder,
  composeOrderTotalWithShipping,
  getActiveShipmentForOrder,
  quoteShipmentForAddresses,
  quoteShipmentForOrder,
  ShippingError,
  type ShippingDeps,
} from "./shipping.service";
import { EnviaApiError } from "../lib/envia-client";
import type { EnviaClient, EnviaGeneratePayload, EnviaQuotePayload, EnviaRate } from "../lib/envia-client";

const ADMIN = { userId: 1, role: "ADMIN", branchId: 1 };
const STAFF = { userId: 2, role: "STAFF", branchId: 1 };
const COUNTER = { userId: 3, role: "COUNTER", branchId: 1 };
const PRODUCTION = { userId: 4, role: "PRODUCTION", branchId: 1 };

const DIMENSIONS = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };

const ORDER_ADDRESS = {
  recipientName: "Ana López",
  phone: "5512345678",
  street: "Av. Reforma",
  exteriorNumber: "123",
  interiorNumber: "4B",
  neighborhood: "Centro",
  city: "Ciudad de México",
  state: "CX",
  zipCode: "06000",
  country: "MX",
  references: "Portón negro",
};

const BRANCH_ORIGIN = {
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

type FakeOrder = {
  id: number;
  branchId: number;
  pickupBranchId: number;
  shippingType: string;
  subtotalBeforeTax: string;
  ivaAmount: string;
  total: string;
  shippingCost: string;
  withAddress?: boolean;
  withOrigin?: boolean;
  stage?: string;
};

type FakeState = {
  orderRow: any;
  shipments: any[];
  orderFiles: any[];
  savedLabels: Array<{ orderId: number; originalName: string; bytes: number }>;
  quoteCalls: EnviaQuotePayload[];
  generateCalls: EnviaGeneratePayload[];
  cancelCalls: Array<{ carrier: string; trackingNumber: string }>;
  lockedOrderIds: number[];
};

function buildDeps(
  order: FakeOrder,
  options: {
    existingShipment?: boolean;
    existingShipmentCarrier?: string;
    existingShipmentTrackingNumber?: string | null;
    label?: string | null;
    totalPrice?: number;
    generateThrows?: Error;
    availableCarriers?: string[];
    availableCarriersThrows?: Error;
    quoteFailsForCarriers?: string[];
    quoteThrows?: Error;
    quoteDelayMsByCarrier?: Record<string, number>;
    cancelThrows?: Error;
    cancelCancelled?: boolean;
  } = {}
) {
  const state: FakeState = {
    orderRow: {
      id: order.id,
      branchId: order.branchId,
      pickupBranchId: order.pickupBranchId,
      shippingType: order.shippingType,
      stage: order.stage ?? "READY",
      subtotalBeforeTax: new Prisma.Decimal(order.subtotalBeforeTax),
      ivaAmount: new Prisma.Decimal(order.ivaAmount),
      total: new Prisma.Decimal(order.total),
      shippingCost: new Prisma.Decimal(order.shippingCost),
      shippingAddress: order.withAddress === false ? null : { ...ORDER_ADDRESS },
      branch: {
        id: order.branchId,
        name: "Sucursal Centro",
        shippingOrigin: order.withOrigin === false ? null : { ...BRANCH_ORIGIN },
      },
    },
    shipments: options.existingShipment
      ? [
          {
            id: 99,
            orderId: order.id,
            status: "PURCHASED",
            carrier: options.existingShipmentCarrier ?? "fedex",
            trackingNumber:
              options.existingShipmentTrackingNumber === undefined
                ? "7520610403"
                : options.existingShipmentTrackingNumber,
          },
        ]
      : [],
    orderFiles: [],
    savedLabels: [],
    quoteCalls: [],
    generateCalls: [],
    cancelCalls: [],
    lockedOrderIds: [],
  };

  // Un carrier por request: /ship/rate/ exige carrier explícito, así que el
  // fake responde con la(s) tarifa(s) de ESE carrier únicamente — igual que
  // el Envia real, que nunca cotiza "todas las paqueterías" de una vez.
  const RATES_BY_CARRIER: Record<string, EnviaRate[]> = {
    fedex: [
      {
        carrier: "fedex",
        carrierDescription: "FedEx",
        service: "express",
        serviceDescription: "FedEx Express",
        deliveryEstimate: "1-2 días",
        deliveryDate: { date: "2026-10-16" },
        totalPrice: 180.5,
        currency: "MXN",
      },
    ],
    dhl: [
      {
        carrier: "dhl",
        carrierDescription: "DHL",
        service: "ground",
        serviceDescription: "DHL Economy",
        deliveryEstimate: "2-4 días",
        deliveryDate: { date: "2026-10-18" },
        totalPrice: 150,
        currency: "MXN",
      },
    ],
  };

  const envia: EnviaClient = {
    getAvailableCarriers: async () => {
      if (options.availableCarriersThrows) throw options.availableCarriersThrows;
      return options.availableCarriers ?? ["fedex", "dhl"];
    },
    quoteShipment: async (payload) => {
      state.quoteCalls.push(payload);
      const carrier = payload.shipment.carrier ?? "";

      const delayMs = options.quoteDelayMsByCarrier?.[carrier];
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));

      if (options.quoteFailsForCarriers?.includes(carrier)) {
        throw options.quoteThrows ?? new EnviaApiError(`${carrier} no cubre esta ruta`, 422);
      }
      return RATES_BY_CARRIER[carrier] ?? [];
    },
    generateShipment: async (payload) => {
      state.generateCalls.push(payload);
      if (options.generateThrows) throw options.generateThrows;
      return {
        carrier: payload.shipment.carrier,
        service: payload.shipment.service,
        shipmentId: 987654,
        trackingNumbers: ["7520610403"],
        // Forma real del sandbox: una entrada por caja, todas con el mismo
        // trackingNumber de la guía.
        packages: payload.packages.map((pkg) => ({ trackingNumber: "7520610403", weight: pkg.weight })),
        trackUrl: "https://tracking.envia.com/7520610403",
        label: options.label === undefined ? "https://files.envia.com/labels/x.pdf" : options.label,
        totalPrice: options.totalPrice ?? 150,
        currency: "MXN",
      };
    },
    downloadLabel: async () => Buffer.from("%PDF-1.4 fake label"),
    cancelShipment: async (carrier, trackingNumber) => {
      state.cancelCalls.push({ carrier, trackingNumber });
      if (options.cancelThrows) throw options.cancelThrows;
      const cancelled = options.cancelCancelled ?? true;
      return { cancelled, raw: { meta: cancelled ? "cancel" : "error" } };
    },
  };

  const tx = {
    $queryRaw: async () => {
      state.lockedOrderIds.push(order.id);
      return [{ id: order.id }];
    },
    orderFile: {
      create: async ({ data, select }: any) => {
        const created = { id: 555, ...data };
        state.orderFiles.push(created);
        return select ? { id: created.id } : created;
      },
    },
    shipment: {
      findFirst: async ({ where }: any) =>
        state.shipments.find(
          (shipment) => shipment.orderId === where.orderId && shipment.status === where.status
        ) ?? null,
      create: async ({ data }: any) => {
        const created = {
          id: 1001 + state.shipments.length,
          purchasedAt: new Date("2026-10-14T12:00:00.000Z"),
          ...data,
          packages: data.packages?.create ?? [],
        };
        state.shipments.push(created);
        return created;
      },
    },
    order: {
      update: async ({ data }: any) => {
        state.orderRow = { ...state.orderRow, ...data };
        return state.orderRow;
      },
      findUnique: async () => ({ shippingCost: state.orderRow.shippingCost }),
    },
  };

  // Simula el serializado real de Postgres: SELECT ... FOR UPDATE hace que
  // una segunda transacción para el mismo Order no pueda ni siquiera
  // arrancar (ni su re-chequeo, ni su llamada a Envia) hasta que la primera
  // haga commit o rollback. Un mutex simple en orden de llegada reproduce
  // exactamente esa serialización para los tests.
  let transactionQueue: Promise<unknown> = Promise.resolve();
  const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = transactionQueue.then(fn, fn);
    transactionQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const deps: ShippingDeps = {
    prisma: {
      order: {
        findUnique: async () => state.orderRow,
      },
      branch: {
        findUnique: async () => ({
          id: order.branchId,
          name: state.orderRow.branch.name,
          shippingOrigin: state.orderRow.branch.shippingOrigin,
        }),
      },
      shipment: {
        findFirst: async ({ where }: any) =>
          state.shipments.find(
            (shipment) => shipment.orderId === where.orderId && shipment.status === where.status
          ) ?? null,
        update: async ({ where, data }: any) => {
          const found = state.shipments.find((shipment) => shipment.id === where.id);
          if (!found) throw new Error(`Shipment ${where.id} no encontrado`);
          Object.assign(found, data);
          return found;
        },
      },
      $transaction: (fn: any) => runSerialized(() => fn(tx)),
    },
    envia,
    saveLabelFile: async ({ orderId, pdf, originalName }) => {
      state.savedLabels.push({ orderId, originalName, bytes: pdf.length });
      return {
        storedName: `uuid-label-${state.savedLabels.length}.pdf`,
        relativePath: `orders/${orderId}/uuid-label-${state.savedLabels.length}.pdf`,
      };
    },
  };

  return { deps, state };
}

const DELIVERY_ORDER: FakeOrder = {
  id: 31275,
  branchId: 1,
  pickupBranchId: 1,
  shippingType: "DELIVERY",
  subtotalBeforeTax: "1000.00",
  ivaAmount: "160.00",
  total: "1160.00",
  shippingCost: "0",
};

test("cotizar un pedido DELIVERY devuelve las tarifas normalizadas sin escribir en la base", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);

  const result = await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], COUNTER, deps);

  assert.equal(result.rates.length, 2);
  assert.deepEqual(result.rates[0], {
    carrier: "fedex",
    carrierDescription: "FedEx",
    service: "express",
    serviceDescription: "FedEx Express",
    deliveryEstimate: "1-2 días",
    deliveryDate: "2026-10-16",
    price: 180.5,
    currency: "MXN",
  });
  // Solo lectura: nada de shipments, archivos ni locks.
  assert.equal(state.shipments.length, 0);
  assert.equal(state.orderFiles.length, 0);
  assert.equal(state.lockedOrderIds.length, 0);
  assert.equal(state.orderRow.shippingCost.toString(), "0");
});

test("la cotización mapea origen y destino con los campos que espera Envia", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);
  await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps);

  const payload = state.quoteCalls[0];
  assert.equal(payload.origin.name, "Sucursal Centro");
  assert.equal(payload.origin.postalCode, "66220");
  assert.equal(payload.origin.number, "1400");
  assert.equal(payload.destination.name, "Ana López");
  assert.equal(payload.destination.postalCode, "06000");
  assert.equal(payload.destination.district, "Centro");
  // El interior y las referencias se mandan juntos en `reference`.
  assert.match(payload.destination.reference ?? "", /Interior 4B/);
  assert.match(payload.destination.reference ?? "", /Portón negro/);
  assert.equal(payload.packages[0].weight, 2);
  assert.deepEqual(payload.packages[0].dimensions, { length: 30, width: 20, height: 15 });
  assert.equal(payload.packages[0].weightUnit, "KG");
  assert.equal(payload.packages[0].lengthUnit, "CM");
  assert.equal(payload.shipment.type, 1);
});

test("cotizar pide las paqueterías activas y cotiza cada una por separado, EN PARALELO (carrier explícito por request)", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    availableCarriers: ["fedex", "dhl"],
    quoteDelayMsByCarrier: { fedex: 60, dhl: 60 },
  });

  const start = Date.now();
  const result = await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps);
  const elapsedMs = Date.now() - start;

  // Una llamada a /ship/rate/ por paquetería, cada una con su carrier.
  assert.equal(state.quoteCalls.length, 2);
  assert.deepEqual(
    state.quoteCalls.map((c) => c.shipment.carrier).sort(),
    ["dhl", "fedex"]
  );
  assert.ok(
    state.quoteCalls.every((c) => c.shipment.type === 1 && typeof c.shipment.carrier === "string"),
    "cada request debe llevar type + carrier explícito, nunca { type: 1 } solo"
  );

  // Las tarifas de ambas paqueterías se juntan en el mismo arreglo.
  assert.equal(result.rates.length, 2);
  assert.deepEqual(
    result.rates.map((r) => r.carrier).sort(),
    ["dhl", "fedex"]
  );

  // Prueba de que SON paralelas: 2 llamadas de 60ms secuenciales tomarían
  // ~120ms+; en paralelo deben resolver en bastante menos de eso.
  assert.ok(
    elapsedMs < 110,
    `las cotizaciones deben lanzarse en paralelo, no una tras otra (tomó ${elapsedMs}ms)`
  );
});

test("si una paquetería falla, se excluye pero las demás sí regresan tarifa (no truena la cotización completa)", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    availableCarriers: ["fedex", "dhl", "estafeta"],
    quoteFailsForCarriers: ["estafeta"],
  });

  const result = await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps);

  assert.equal(state.quoteCalls.length, 3, "se intentan las 3, aunque una falle");
  assert.equal(result.rates.length, 2, "solo las 2 que sí respondieron");
  assert.deepEqual(
    result.rates.map((r) => r.carrier).sort(),
    ["dhl", "fedex"]
  );
});

test("si TODAS las paqueterías fallan, la cotización completa propaga el error", async () => {
  const { deps } = buildDeps(DELIVERY_ORDER, {
    availableCarriers: ["fedex", "dhl"],
    quoteFailsForCarriers: ["fedex", "dhl"],
    quoteThrows: new EnviaApiError("Ninguna paquetería cubre esta ruta", 422),
  });

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps),
    (error: unknown) => error instanceof EnviaApiError && error.status === 422
  );
});

test("si falla la CONSULTA de paqueterías activas (no una cotización individual), usa el respaldo fijo de México y sigue cotizando en vez de tronar todo", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    availableCarriersThrows: new EnviaApiError("Envia.com respondió 404", 404),
  });

  const originalWarn = console.warn;
  const warnCalls: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    warnCalls.push(args);
  };

  try {
    const result = await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps);

    // Se sigue intentando cotizar: con el respaldo fijo, no con lista vacía.
    const attemptedCarriers = state.quoteCalls.map((c) => c.shipment.carrier).sort();
    assert.ok(attemptedCarriers.includes("fedex"));
    assert.ok(attemptedCarriers.includes("dhl"));
    assert.ok(
      attemptedCarriers.length >= 10,
      "el respaldo tiene ~11 paqueterías conocidas de México, no solo 2"
    );

    // Las que sí tienen tarifa en el fake (fedex/dhl) se combinan igual que
    // siempre; el resto del respaldo (sin tarifa configurada en el fake) se
    // excluye sin tronar, igual que una paquetería real sin cobertura.
    assert.equal(result.rates.length, 2);
    assert.deepEqual(result.rates.map((r) => r.carrier).sort(), ["dhl", "fedex"]);

    // Evidencia en logs (console.warn, no console.error: no debe alarmar al staff).
    assert.equal(warnCalls.length, 1);
    assert.match(String(warnCalls[0][0]), /respaldo/i);
  } finally {
    console.warn = originalWarn;
  }
});

test("sin paqueterías activas configuradas en Envia, el error es claro y no se intenta cotizar nada", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { availableCarriers: [] });

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 502 && error.code === "NO_ACTIVE_CARRIERS"
  );
  assert.equal(state.quoteCalls.length, 0);
});

test("falta el origen de envío de la sucursal → 400 con mensaje claro", async () => {
  const { deps } = buildDeps({ ...DELIVERY_ORDER, withOrigin: false });

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.status === 400 &&
      error.code === "BRANCH_ORIGIN_MISSING" &&
      /origen de envío de la sucursal/i.test(error.message)
  );
});

test("falta la dirección de envío del pedido → 400 con mensaje claro", async () => {
  const { deps } = buildDeps({ ...DELIVERY_ORDER, withAddress: false });

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.status === 400 &&
      error.code === "ORDER_ADDRESS_MISSING"
  );
});

test("un pedido PICKUP no se puede cotizar ni comprar", async () => {
  const pickup = { ...DELIVERY_ORDER, shippingType: "PICKUP" };

  await assert.rejects(
    () => quoteShipmentForOrder(pickup.id, [DIMENSIONS], ADMIN, buildDeps(pickup).deps),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 400 && error.code === "ORDER_NOT_DELIVERY"
  );

  await assert.rejects(
    () =>
      buyShipmentForOrder(
        pickup.id,
        { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
        ADMIN,
        buildDeps(pickup).deps
      ),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 400 && error.code === "ORDER_NOT_DELIVERY"
  );
});

test("un pedido que no está en READY no se puede cotizar ni comprar (ORDER_NOT_READY) y no llama a Envia", async () => {
  for (const stage of ["REGISTERED", "IN_PROGRESS", "DELIVERED"]) {
    const notReady = { ...DELIVERY_ORDER, stage };

    const quoteFake = buildDeps(notReady);
    await assert.rejects(
      () => quoteShipmentForOrder(notReady.id, [DIMENSIONS], ADMIN, quoteFake.deps),
      (error: unknown) =>
        error instanceof ShippingError && error.status === 400 && error.code === "ORDER_NOT_READY"
    );
    assert.equal(quoteFake.state.quoteCalls.length, 0);

    const buyFake = buildDeps(notReady);
    await assert.rejects(
      () =>
        buyShipmentForOrder(
          notReady.id,
          { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
          ADMIN,
          buyFake.deps
        ),
      (error: unknown) =>
        error instanceof ShippingError && error.status === 400 && error.code === "ORDER_NOT_READY"
    );
    assert.equal(buyFake.state.generateCalls.length, 0);
    assert.equal(buyFake.state.shipments.length, 0);
  }
});

test("un pedido en READY se cotiza y se compra normalmente", async () => {
  const ready = { ...DELIVERY_ORDER, stage: "READY" };

  const quoteFake = buildDeps(ready);
  const result = await quoteShipmentForOrder(ready.id, [DIMENSIONS], ADMIN, quoteFake.deps);
  assert.equal(result.rates.length, 2);

  const buyFake = buildDeps(ready);
  await buyShipmentForOrder(
    ready.id,
    { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
    ADMIN,
    buyFake.deps
  );
  assert.equal(buyFake.state.generateCalls.length, 1);
});

test("comprar una segunda guía con una activa → 409 y no se llama a Envia", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { existingShipment: true });

  await assert.rejects(
    () =>
      buyShipmentForOrder(
        DELIVERY_ORDER.id,
        { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
        ADMIN,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.status === 409 &&
      error.code === "SHIPMENT_ALREADY_PURCHASED"
  );

  assert.equal(state.generateCalls.length, 0, "no debe gastar dinero si ya hay guía activa");
});

test("CORRECCIÓN 1 — CONCURRENCIA: dos compras casi simultáneas para el mismo pedido nunca compran dos guías reales", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 150 });

  // Dos "clics" casi simultáneos (dos usuarios, o doble clic) para el mismo
  // pedido, sin esperar a que el primero termine antes de lanzar el segundo.
  const outcomes = await Promise.allSettled([
    buyShipmentForOrder(
      DELIVERY_ORDER.id,
      { packages: [DIMENSIONS], carrier: "dhl", service: "ground" },
      ADMIN,
      deps
    ),
    buyShipmentForOrder(
      DELIVERY_ORDER.id,
      { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
      STAFF,
      deps
    ),
  ]);

  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter(
    (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected"
  );

  assert.equal(fulfilled.length, 1, "exactamente una de las dos compras debe tener éxito");
  assert.equal(rejected.length, 1, "la otra debe rechazarse con 409, nunca con éxito también");

  const rejectedReason: unknown = rejected[0].reason;
  assert.ok(rejectedReason instanceof ShippingError);
  const shippingError = rejectedReason as ShippingError;
  assert.equal(shippingError.status, 409);
  assert.equal(shippingError.code, "SHIPMENT_ALREADY_PURCHASED");

  // El punto crítico: a pesar de dos solicitudes casi simultáneas, Envia sólo
  // se llamó UNA vez — nunca se compraron dos guías reales.
  assert.equal(
    state.generateCalls.length,
    1,
    "envia.generateShipment debe llamarse exactamente 1 vez, nunca 2"
  );
  assert.equal(state.shipments.length, 1, "sólo debe quedar un Shipment creado");
  assert.equal(state.orderFiles.length, 1, "sólo debe quedar un OrderFile de guía creado");
});

test("compra exitosa: crea Shipment + OrderFile de la guía y suma el envío al total sin IVA", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 150 });

  const result = await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "dhl", service: "ground" },
    STAFF,
    deps
  );

  // 1000 (producto) + 160 (IVA) + 150 (envío sin IVA) = 1310
  assert.equal(result.shippingCost, "150");
  assert.equal(result.total, "1310");
  assert.equal(state.orderRow.shippingCost.toString(), "150");
  assert.equal(state.orderRow.total.toString(), "1310");
  // El IVA del producto no se recalcula sobre el envío.
  assert.equal(state.orderRow.ivaAmount.toString(), "160");

  assert.equal(result.shipment.carrier, "dhl");
  assert.equal(result.shipment.service, "ground");
  assert.equal(result.shipment.trackingNumber, "7520610403");
  assert.equal(result.shipment.envioShipmentId, "987654");
  assert.equal(result.shipment.cost, 150);

  // El PDF se guardó como OrderFile tipo SHIPPING_LABEL ligado al Shipment.
  assert.equal(state.savedLabels.length, 1);
  assert.equal(state.orderFiles.length, 1);
  assert.equal(state.orderFiles[0].type, "SHIPPING_LABEL");
  assert.equal(state.orderFiles[0].mimeType, "application/pdf");
  assert.equal(state.orderFiles[0].uploadedById, STAFF.userId);
  assert.equal(result.shipment.orderFileId, 555);

  // Se bloqueó el Order con SELECT ... FOR UPDATE antes de escribir.
  assert.deepEqual(state.lockedOrderIds, [DELIVERY_ORDER.id]);
});

test("REGRESIÓN: /ship/generate/ manda printFormat + printSize (Envia los exige ahí, no en /ship/rate/)", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 150 });

  await quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], ADMIN, deps);
  await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "dhl", service: "ground" },
    ADMIN,
    deps
  );

  // La cotización NO debe llevar printFormat/printSize: /ship/rate/ no los
  // pide y mandarlos ahí no está probado contra el sandbox real.
  for (const quoteCall of state.quoteCalls) {
    assert.equal(quoteCall.settings?.printFormat, undefined);
    assert.equal(quoteCall.settings?.printSize, undefined);
  }

  // La compra SÍ debe llevarlos: confirmado contra el sandbox real que
  // /ship/generate/ responde 400 "Required property missing: printFormat"
  // y luego "...printSize" si faltan.
  assert.equal(state.generateCalls.length, 1);
  assert.equal(state.generateCalls[0].settings?.printFormat, "PDF");
  assert.equal(state.generateCalls[0].settings?.printSize, "STOCK_4X6");
});

test("si Envia no devuelve PDF, la compra sigue pero sin OrderFile ligado", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { label: null });

  const result = await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
    ADMIN,
    deps
  );

  assert.equal(result.shipment.orderFileId, null);
  assert.equal(state.orderFiles.length, 0);
  assert.equal(state.orderRow.shippingCost.toString(), "150");
});

test("COUNTER puede cotizar Y comprar (mostrador crea pedidos y compra la guía ahí mismo); PRODUCTION no puede ni cotizar ni comprar", async () => {
  // COUNTER ahora sí puede comprar — antes solo cotizaba.
  const bought = await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
    COUNTER,
    buildDeps(DELIVERY_ORDER, { totalPrice: 150 }).deps
  );
  assert.equal(bought.shipment.carrier, "fedex");

  await assert.rejects(
    () =>
      buyShipmentForOrder(
        DELIVERY_ORDER.id,
        { packages: [DIMENSIONS], carrier: "fedex", service: "express" },
        PRODUCTION,
        buildDeps(DELIVERY_ORDER).deps
      ),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 403 && error.code === "SHIPPING_FORBIDDEN"
  );

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [DIMENSIONS], PRODUCTION, buildDeps(DELIVERY_ORDER).deps),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 403 && error.code === "SHIPPING_FORBIDDEN"
  );

  // COUNTER sí cotiza.
  const quoted = await quoteShipmentForOrder(
    DELIVERY_ORDER.id,
    [DIMENSIONS],
    COUNTER,
    buildDeps(DELIVERY_ORDER).deps
  );
  assert.equal(quoted.rates.length, 2);
});

const PACKAGES = [
  { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 },
  { weightKg: 3.5, lengthCm: 40, widthCm: 30, heightCm: 20 },
  { weightKg: 1, lengthCm: 20, widthCm: 20, heightCm: 10 },
];

test("cotizar con varios paquetes manda un objeto por caja con sus propias medidas y reparte el valor declarado", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);

  await quoteShipmentForOrder(DELIVERY_ORDER.id, PACKAGES, ADMIN, deps);

  const payload = state.quoteCalls[0];
  assert.equal(payload.packages.length, 3);
  assert.deepEqual(
    payload.packages.map((pkg) => [pkg.weight, pkg.dimensions.length, pkg.dimensions.width, pkg.dimensions.height]),
    [
      [2, 30, 20, 15],
      [3.5, 40, 30, 20],
      [1, 20, 20, 10],
    ]
  );
  // 1000 / 3 → 333.33 + 333.33 + 333.34: suma exactamente el subtotal.
  assert.deepEqual(payload.packages.map((pkg) => pkg.declaredValue), [333.33, 333.33, 333.34]);
});

test("comprar con varios paquetes: UNA llamada a Envia, UNA guía/PDF, y las medidas de cada caja guardadas", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 732.37 });

  const result = await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: PACKAGES, carrier: "dhl", service: "ground" },
    ADMIN,
    deps
  );

  assert.equal(state.generateCalls.length, 1);
  assert.equal(state.generateCalls[0].packages.length, 3);
  assert.equal(state.shipments.length, 1);
  assert.equal(state.orderFiles.length, 1);
  assert.equal(state.savedLabels.length, 1);

  assert.equal(result.shipment.packageCount, 3);
  assert.equal(result.shipment.cost, 732.37);
  assert.equal(result.shippingCost, "732.37");
  assert.deepEqual(result.shipment.packages, [
    { packageIndex: 1, weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15, trackingNumber: "7520610403" },
    { packageIndex: 2, weightKg: 3.5, lengthCm: 40, widthCm: 30, heightCm: 20, trackingNumber: "7520610403" },
    { packageIndex: 3, weightKg: 1, lengthCm: 20, widthCm: 20, heightCm: 10, trackingNumber: "7520610403" },
  ]);

  // El GET del envío activo regresa la guía con todas sus cajas.
  const active = await getActiveShipmentForOrder(DELIVERY_ORDER.id, ADMIN, deps);
  assert.equal(active.shipment?.packageCount, 3);
  assert.equal(active.shipment?.packages.length, 3);
});

test("cancelar una guía de varios paquetes es UNA cancelación (la guía ampara todas las cajas)", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 732.37 });
  await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: PACKAGES, carrier: "dhl", service: "ground" },
    ADMIN,
    deps
  );

  const result = await cancelShipmentForOrder(DELIVERY_ORDER.id, deps);

  assert.deepEqual(result, { attempted: true, cancelled: true });
  assert.deepEqual(state.cancelCalls, [{ carrier: "dhl", trackingNumber: "7520610403" }]);
  assert.equal(state.shipments[0].status, "CANCELLED");
});

test("paquetes: vacío o más de 5 se rechaza; un paquete inválido dice cuál es", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);

  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, [], ADMIN, deps),
    (error: unknown) => error instanceof ShippingError && error.code === "INVALID_DIMENSIONS"
  );
  await assert.rejects(
    () => quoteShipmentForOrder(DELIVERY_ORDER.id, Array(6).fill(DIMENSIONS), ADMIN, deps),
    (error: unknown) => error instanceof ShippingError && error.code === "TOO_MANY_PACKAGES"
  );
  await assert.rejects(
    () =>
      buyShipmentForOrder(
        DELIVERY_ORDER.id,
        { packages: [DIMENSIONS, { ...DIMENSIONS, weightKg: 0 }], carrier: "dhl", service: "ground" },
        ADMIN,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.code === "INVALID_DIMENSIONS" &&
      error.message.startsWith("Paquete 2:")
  );
  assert.equal(state.quoteCalls.length, 0);
  assert.equal(state.generateCalls.length, 0);
});

test("dimensiones inválidas se rechazan antes de llamar a Envia", async () => {
  for (const bad of [
    { ...DIMENSIONS, weightKg: 0 },
    { ...DIMENSIONS, lengthCm: -1 },
    { ...DIMENSIONS, widthCm: Number.NaN },
    { ...DIMENSIONS, heightCm: 0 },
  ]) {
    const { deps, state } = buildDeps(DELIVERY_ORDER);
    await assert.rejects(
      () => quoteShipmentForOrder(DELIVERY_ORDER.id, [bad], ADMIN, deps),
      (error: unknown) =>
        error instanceof ShippingError && error.code === "INVALID_DIMENSIONS"
    );
    assert.equal(state.quoteCalls.length, 0);
  }
});

test("GET del envío activo devuelve el shipment con el orderFileId para reusar la descarga existente", async () => {
  const { deps } = buildDeps(DELIVERY_ORDER);
  await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "dhl", service: "ground" },
    ADMIN,
    deps
  );

  const active = await getActiveShipmentForOrder(DELIVERY_ORDER.id, COUNTER, deps);
  assert.ok(active.shipment);
  assert.equal(active.shipment?.orderFileId, 555);
  assert.equal(active.shipment?.status, "PURCHASED");
  assert.equal(active.shippingCost, "150");
});

test("CASO PUNTO 6: editar items después de comprar la guía conserva shippingCost y su parte del total", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { totalPrice: 150 });

  await buyShipmentForOrder(
    DELIVERY_ORDER.id,
    { packages: [DIMENSIONS], carrier: "dhl", service: "ground" },
    ADMIN,
    deps
  );
  assert.equal(state.orderRow.shippingCost.toString(), "150");
  assert.equal(state.orderRow.total.toString(), "1310");

  // Simula el recálculo que hace updateOrder al cambiar cantidades: el
  // subtotal de producto baja de 1000 a 500 (y el IVA de 160 a 80), usando
  // EXACTAMENTE el mismo helper que usan los dos caminos de updateOrder.
  const newSubtotal = new Prisma.Decimal("500.00");
  const newIva = new Prisma.Decimal("80.00");
  const shippingCostUnderLock = state.orderRow.shippingCost;

  const recomputedTotal = composeOrderTotalWithShipping(newSubtotal, newIva, shippingCostUnderLock);

  assert.equal(
    shippingCostUnderLock.toString(),
    "150",
    "el costo de envío no se borra al editar items"
  );
  assert.equal(
    recomputedTotal.toString(),
    "730",
    "500 producto + 80 IVA + 150 envío = 730 (el envío sobrevive intacto)"
  );
});

const DRAFT_DESTINATION = {
  recipientName: "Ana López",
  phone: "5512345678",
  street: "Av. Reforma",
  exteriorNumber: "123",
  interiorNumber: "4B",
  neighborhood: "Centro",
  city: "Ciudad de México",
  state: "CX",
  zipCode: "06000",
  references: "Portón negro",
};

test("quoteShipmentForAddresses cotiza sin Order y sin tocar la base de datos", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);

  const result = await quoteShipmentForAddresses(
    { ...DIMENSIONS, branchId: DELIVERY_ORDER.branchId, destination: DRAFT_DESTINATION },
    COUNTER,
    deps
  );

  assert.equal(result.rates.length, 2);
  assert.equal(result.rates[0].carrier, "fedex");

  const payload = state.quoteCalls[0];
  assert.equal(payload.origin.name, "Sucursal Centro");
  assert.equal(payload.destination.name, "Ana López");
  assert.equal(payload.destination.postalCode, "06000");
  // El valor declarado usa el default (1): todavía no hay subtotal de pedido.
  assert.equal(payload.packages[0].declaredValue, 1);

  assert.equal(state.shipments.length, 0);
  assert.equal(state.orderFiles.length, 0);
  assert.equal(state.lockedOrderIds.length, 0);
});

test("quoteShipmentForAddresses: falta el origen de la sucursal → 400 con mensaje claro", async () => {
  const { deps } = buildDeps({ ...DELIVERY_ORDER, withOrigin: false });

  await assert.rejects(
    () =>
      quoteShipmentForAddresses(
        { ...DIMENSIONS, branchId: DELIVERY_ORDER.branchId, destination: DRAFT_DESTINATION },
        ADMIN,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.status === 400 &&
      error.code === "BRANCH_ORIGIN_MISSING"
  );
});

test("quoteShipmentForAddresses: dirección de destino incompleta → 400 antes de llamar a Envia", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER);

  await assert.rejects(
    () =>
      quoteShipmentForAddresses(
        {
          ...DIMENSIONS,
          branchId: DELIVERY_ORDER.branchId,
          destination: { ...DRAFT_DESTINATION, city: "" },
        },
        ADMIN,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError &&
      error.status === 400 &&
      error.code === "DESTINATION_ADDRESS_INCOMPLETE"
  );
  assert.equal(state.quoteCalls.length, 0);
});

test("quoteShipmentForAddresses: COUNTER de otra sucursal no puede cotizar", async () => {
  const { deps } = buildDeps(DELIVERY_ORDER);
  const counterOtherBranch = { userId: 9, role: "COUNTER", branchId: 2 };

  await assert.rejects(
    () =>
      quoteShipmentForAddresses(
        { ...DIMENSIONS, branchId: DELIVERY_ORDER.branchId, destination: DRAFT_DESTINATION },
        counterOtherBranch,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 403 && error.code === "SHIPPING_FORBIDDEN"
  );
});

test("quoteShipmentForAddresses: PRODUCTION no puede cotizar", async () => {
  const { deps } = buildDeps(DELIVERY_ORDER);

  await assert.rejects(
    () =>
      quoteShipmentForAddresses(
        { ...DIMENSIONS, branchId: DELIVERY_ORDER.branchId, destination: DRAFT_DESTINATION },
        PRODUCTION,
        deps
      ),
    (error: unknown) =>
      error instanceof ShippingError && error.status === 403 && error.code === "SHIPPING_FORBIDDEN"
  );
});

test("composeOrderTotalWithShipping nunca aplica IVA sobre el envío", () => {
  const subtotal = new Prisma.Decimal("1000");
  const iva = new Prisma.Decimal("160");
  const shipping = new Prisma.Decimal("150");

  assert.equal(composeOrderTotalWithShipping(subtotal, iva, shipping).toString(), "1310");
  // Sin envío el total es el de producto, idéntico al comportamiento previo.
  assert.equal(
    composeOrderTotalWithShipping(subtotal, iva, new Prisma.Decimal(0)).toString(),
    "1160"
  );
});

test("cancelShipmentForOrder: sin guía comprada, no hace nada", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, { existingShipment: false });

  const result = await cancelShipmentForOrder(DELIVERY_ORDER.id, deps);

  assert.deepEqual(result, { attempted: false });
  assert.equal(state.cancelCalls.length, 0);
});

test("cancelShipmentForOrder: cancelación exitosa pasa el Shipment a CANCELLED", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    existingShipment: true,
    existingShipmentCarrier: "fedex",
    existingShipmentTrackingNumber: "794897755183",
  });

  const result = await cancelShipmentForOrder(DELIVERY_ORDER.id, deps);

  assert.deepEqual(result, { attempted: true, cancelled: true });
  assert.deepEqual(state.cancelCalls, [{ carrier: "fedex", trackingNumber: "794897755183" }]);
  assert.equal(state.shipments[0].status, "CANCELLED");
});

test("cancelShipmentForOrder: si Envia rechaza la cancelación (lanza), no cambia el status y regresa el motivo sin lanzar", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    existingShipment: true,
    cancelThrows: new EnviaApiError("Shipment is already canceled", 422),
  });

  const result = await cancelShipmentForOrder(DELIVERY_ORDER.id, deps);

  assert.deepEqual(result, {
    attempted: true,
    cancelled: false,
    reason: "Shipment is already canceled",
  });
  assert.equal(state.shipments[0].status, "PURCHASED", "el status no debe cambiar si Envia rechazó");
});

test("cancelShipmentForOrder: si Envia responde pero no confirma (cancelled:false), tampoco cambia el status", async () => {
  const { deps, state } = buildDeps(DELIVERY_ORDER, {
    existingShipment: true,
    cancelCancelled: false,
  });

  const result = await cancelShipmentForOrder(DELIVERY_ORDER.id, deps);

  assert.deepEqual(result, {
    attempted: true,
    cancelled: false,
    reason: "Envia.com no confirmó la cancelación de la guía",
  });
  assert.equal(state.shipments[0].status, "PURCHASED");
});

test("cancelKnownEnviaShipment: para deleteOrder — el Shipment ya no existe en la BD (cascade), solo avisa a Envia sin tocar la base de datos", async () => {
  // Sin existingShipment: simula que tx.order.delete ya borró en cascada el
  // Shipment, así que deps.prisma.shipment.update ni siquiera debería
  // llamarse (no hay fila que actualizar).
  const { deps } = buildDeps(DELIVERY_ORDER, { existingShipment: false });

  const result = await cancelKnownEnviaShipment(
    { carrier: "fedex", trackingNumber: "794897755183" },
    deps
  );

  assert.deepEqual(result, { attempted: true, cancelled: true });
});

test("cancelKnownEnviaShipment: si Envia rechaza, regresa el motivo sin lanzar y sin tocar la BD", async () => {
  const { deps } = buildDeps(DELIVERY_ORDER, {
    existingShipment: false,
    cancelThrows: new EnviaApiError("Shipment not found", 422),
  });

  const result = await cancelKnownEnviaShipment(
    { carrier: "fedex", trackingNumber: "0000000000" },
    deps
  );

  assert.deepEqual(result, { attempted: true, cancelled: false, reason: "Shipment not found" });
});
