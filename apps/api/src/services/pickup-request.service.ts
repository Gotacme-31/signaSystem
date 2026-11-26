import { OrderStage, Prisma, ShipmentStatus, ShippingType } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  enviaErrorCode,
  getEnviaPickupCarriersMX,
  requestEnviaPickup,
  type EnviaPickupConfirmation,
  type EnviaPickupPayload,
} from "../lib/envia-client";
import { getAccessibleBranchIdsForUser } from "../lib/branchAccess";
import {
  addBusinessDays,
  businessDateToUtcNoon,
  businessDayOfWeek,
  businessTimeKeyFromDate,
  todayBusinessDateKey,
} from "../lib/business-time";
import {
  BUY_ROLES,
  originToEnviaAddress,
  ShippingError,
  type BranchOriginRow,
  type ShippingAuthUser,
} from "./shipping.service";

// Pantalla "Recolecciones": el staff pide a la paquetería que pase por las
// guías ya compradas. Una solicitud = UNA sucursal (un origen) + UNA
// paquetería; Envia solo combina guías del mismo origen y paquetería.

// ---------- Ventana de recolección (siempre calculada aquí) ----------

// 10:00–18:00 y no 9:00: DHL rechaza timeFrom 9 en el sandbox ("Invalid
// pickup start time"); Paquetexpress acepta 9 y 10. 10 sirve para ambas.
export const PICKUP_TIME_FROM = 10;
export const PICKUP_TIME_TO = 18;
const SAME_DAY_CUTOFF = "11:00";

export type PickupWindow = {
  date: string; // YYYY-MM-DD, hora de negocio (America/Mexico_City)
  timeFrom: number;
  timeTo: number;
  sameDay: boolean;
};

// Antes de las 11:00 → hoy; a partir de las 11:00:00 → el día siguiente.
// Sábado y domingo se brincan al lunes: Envia los rechaza ("Cannot schedule
// a pickup for requested day").
function skipWeekend(date: string): string {
  let next = date;
  while (businessDayOfWeek(next) === 0 || businessDayOfWeek(next) === 6) {
    next = addBusinessDays(next, 1);
  }
  return next;
}

export function computePickupWindow(now: Date = new Date()): PickupWindow {
  const today = todayBusinessDateKey(now);
  const sameDay = businessTimeKeyFromDate(now) < SAME_DAY_CUTOFF;

  const date = skipWeekend(sameDay ? today : addBusinessDays(today, 1));

  return { date, timeFrom: PICKUP_TIME_FROM, timeTo: PICKUP_TIME_TO, sameDay: date === today };
}

// Siguiente día hábil (lunes a viernes) después de `date`.
export function nextPickupDate(date: string): string {
  return skipWeekend(addBusinessDays(date, 1));
}

// Envia 1139 "Cannot schedule a pickup for requested day": la paquetería
// bloquea ESE día (p. ej. Thanksgiving para DHL/FedEx) y no hay forma de
// saberlo antes. Solo ese código hace avanzar la fecha; 1134 ("Time overdue
// for same day pickup"), 1300 ("Pickup Date too far in future") o "ya hay
// recolección hoy" significan otra cosa y fallan tal cual.
export const ENVIA_PICKUP_DAY_UNAVAILABLE_CODE = 1139;
// 3 reintentos cubren un festivo pegado a otro (24–25 dic, 31 dic–1 ene) con
// fin de semana de por medio; más allá, la paquetería suele rechazar por
// "fecha demasiado lejana" de todos modos.
export const MAX_PICKUP_DATE_RETRIES = 3;

// ---------- Elegibilidad ----------

// Guía comprada, con rastreo, sin recolección solicitada, de un pedido
// DELIVERY que sigue activo (ni entregado ni cancelado). La sucursal es
// order.branchId: la misma que usa la compra de la guía para el origen.
export const PICKUP_ELIGIBLE_WHERE = {
  status: ShipmentStatus.PURCHASED,
  trackingNumber: { not: null },
  pickupRequestId: null,
  order: {
    shippingType: ShippingType.DELIVERY,
    stage: { not: OrderStage.DELIVERED },
    inventoryReturnedAt: null,
  },
} satisfies Prisma.ShipmentWhereInput;

const ELIGIBLE_SHIPMENT_SELECT = {
  id: true,
  carrier: true,
  trackingNumber: true,
  packageCount: true,
  packages: { select: { weightKg: true } },
  order: { select: { id: true, branchId: true, branch: { select: { name: true } } } },
} as const;

type EligibleShipmentRow = {
  id: number;
  carrier: string;
  trackingNumber: string | null;
  packageCount: number;
  packages: Array<{ weightKg: Prisma.Decimal | number | string }>;
  order: { id: number; branchId: number; branch: { name: string } };
};

function eligibleWhereFor(branchIds: number[] | null, carrier?: string): Prisma.ShipmentWhereInput {
  return {
    ...PICKUP_ELIGIBLE_WHERE,
    ...(carrier ? { carrier } : {}),
    order: {
      ...PICKUP_ELIGIBLE_WHERE.order,
      ...(branchIds ? { branchId: { in: branchIds } } : {}),
    },
  };
}

function shipmentWeightKg(shipment: EligibleShipmentRow): number {
  return shipment.packages.reduce((sum, pkg) => sum + Number(pkg.weightKg), 0);
}

function roundKg(value: number): number {
  return Math.round(value * 100) / 100;
}

// ---------- Dependencias ----------

export type PickupRequestDeps = {
  prisma: {
    shipment: { findMany: (args: any) => Promise<EligibleShipmentRow[]> };
    branch: {
      findUnique: (args: any) => Promise<{ id: number; name: string; shippingOrigin: BranchOriginRow | null } | null>;
    };
    pickupRequest: { findMany: (args: any) => Promise<PickupHistoryRow[]> };
    $transaction: <T>(fn: (tx: any) => Promise<T>, options?: { timeout?: number; maxWait?: number }) => Promise<T>;
  };
  getPickupCarriers: () => Promise<string[]>;
  requestPickup: (payload: EnviaPickupPayload) => Promise<EnviaPickupConfirmation>;
  getAccessibleBranchIds: (authUser: ShippingAuthUser) => Promise<number[]>;
  now: () => Date;
};

function defaultDeps(): PickupRequestDeps {
  return {
    prisma: prisma as unknown as PickupRequestDeps["prisma"],
    getPickupCarriers: () => getEnviaPickupCarriersMX(),
    requestPickup: requestEnviaPickup,
    getAccessibleBranchIds: getAccessibleBranchIdsForUser,
    now: () => new Date(),
  };
}

function assertPickupRole(authUser: ShippingAuthUser) {
  if (!BUY_ROLES.includes(authUser.role)) {
    throw new ShippingError("No autorizado para solicitar recolecciones", 403, "SHIPPING_FORBIDDEN");
  }
}

// null = sin filtro (ADMIN ve todas las sucursales).
async function accessibleBranchIdsOrAll(
  authUser: ShippingAuthUser,
  deps: PickupRequestDeps
): Promise<number[] | null> {
  if (authUser.role === "ADMIN") return null;
  const branchIds = await deps.getAccessibleBranchIds(authUser);
  if (branchIds.length === 0) {
    throw new ShippingError("Usuario sin sucursal asignada", 403, "NO_BRANCH_ASSIGNED");
  }
  return branchIds;
}

export type PickupSupport = "SUPPORTED" | "UNSUPPORTED" | "UNKNOWN";

async function loadPickupCarriers(deps: PickupRequestDeps): Promise<string[] | null> {
  try {
    return await deps.getPickupCarriers();
  } catch (error) {
    console.warn(
      "No se pudo consultar carrier-action de Envia:",
      error instanceof Error ? error.message : error
    );
    return null;
  }
}

function pickupSupportFor(carrier: string, pickupCarriers: string[] | null): PickupSupport {
  if (!pickupCarriers) return "UNKNOWN";
  const normalized = carrier.trim().toLowerCase();
  return pickupCarriers.some((name) => name.toLowerCase() === normalized) ? "SUPPORTED" : "UNSUPPORTED";
}

// ---------- Vista previa (GET) ----------

export type PickupGroup = {
  branchId: number;
  carrier: string;
  pickupSupport: PickupSupport;
  totalPackages: number;
  totalWeightKg: number;
  shipments: Array<{
    shipmentId: number;
    orderId: number;
    trackingNumber: string;
    packageCount: number;
    weightKg: number;
  }>;
};

export type PickupGroupsResult = {
  window: PickupWindow;
  branches: Array<{ branchId: number; branchName: string; groups: PickupGroup[] }>;
};

// Agrupa estrictamente por (sucursal, paquetería): nunca mezcla ninguna de
// las dos.
export function groupEligibleShipments(
  rows: EligibleShipmentRow[],
  pickupCarriers: string[] | null
): PickupGroupsResult["branches"] {
  const branches = new Map<number, { branchId: number; branchName: string; groups: Map<string, PickupGroup> }>();

  for (const row of rows) {
    if (!row.trackingNumber) continue;
    const branchId = row.order.branchId;
    let branch = branches.get(branchId);
    if (!branch) {
      branch = { branchId, branchName: row.order.branch.name, groups: new Map() };
      branches.set(branchId, branch);
    }

    let group = branch.groups.get(row.carrier);
    if (!group) {
      group = {
        branchId,
        carrier: row.carrier,
        pickupSupport: pickupSupportFor(row.carrier, pickupCarriers),
        totalPackages: 0,
        totalWeightKg: 0,
        shipments: [],
      };
      branch.groups.set(row.carrier, group);
    }

    const weightKg = roundKg(shipmentWeightKg(row));
    group.shipments.push({
      shipmentId: row.id,
      orderId: row.order.id,
      trackingNumber: row.trackingNumber,
      packageCount: row.packageCount,
      weightKg,
    });
    group.totalPackages += row.packageCount;
    group.totalWeightKg = roundKg(group.totalWeightKg + weightKg);
  }

  return Array.from(branches.values())
    .sort((a, b) => a.branchName.localeCompare(b.branchName))
    .map((branch) => ({
      branchId: branch.branchId,
      branchName: branch.branchName,
      groups: Array.from(branch.groups.values()).sort((a, b) => a.carrier.localeCompare(b.carrier)),
    }));
}

export async function listPickupGroups(
  authUser: ShippingAuthUser,
  deps: PickupRequestDeps = defaultDeps()
): Promise<PickupGroupsResult> {
  assertPickupRole(authUser);
  const branchIds = await accessibleBranchIdsOrAll(authUser, deps);

  const rows = await deps.prisma.shipment.findMany({
    where: eligibleWhereFor(branchIds),
    orderBy: { id: "asc" },
    select: ELIGIBLE_SHIPMENT_SELECT,
  });
  const pickupCarriers = rows.length > 0 ? await loadPickupCarriers(deps) : [];

  return {
    window: computePickupWindow(deps.now()),
    branches: groupEligibleShipments(rows, pickupCarriers),
  };
}

// ---------- Historial (GET /shipping/pickups/history) ----------

const PICKUP_HISTORY_SELECT = {
  id: true,
  branchId: true,
  carrier: true,
  pickupDate: true,
  pickupTimeFrom: true,
  pickupTimeTo: true,
  totalPackages: true,
  totalWeightKg: true,
  pickupNumber: true,
  cost: true,
  requestedAt: true,
  branch: { select: { name: true } },
  shipments: {
    orderBy: { id: "asc" },
    select: {
      id: true,
      trackingNumber: true,
      packageCount: true,
      packages: { select: { weightKg: true } },
      order: { select: { id: true } },
    },
  },
} as const;

type PickupHistoryRow = {
  id: number;
  branchId: number;
  carrier: string;
  pickupDate: Date;
  pickupTimeFrom: number;
  pickupTimeTo: number;
  totalPackages: number;
  totalWeightKg: Prisma.Decimal | number | string;
  pickupNumber: string | null;
  cost: Prisma.Decimal | number | string | null;
  requestedAt: Date;
  branch: { name: string };
  shipments: Array<{
    id: number;
    trackingNumber: string | null;
    packageCount: number;
    packages: Array<{ weightKg: Prisma.Decimal | number | string }>;
    order: { id: number };
  }>;
};

export type PickupHistoryStatus = "SCHEDULED" | "PAST";

export type PickupHistoryEntry = {
  pickupRequestId: number;
  branchId: number;
  branchName: string;
  carrier: string;
  status: PickupHistoryStatus;
  window: PickupWindow;
  pickupNumber: string | null;
  cost: number | null;
  totalPackages: number;
  totalWeightKg: number;
  requestedAt: string;
  shipments: Array<{
    shipmentId: number;
    orderId: number;
    trackingNumber: string | null;
    packageCount: number;
    weightKg: number;
  }>;
};

// Mismo agrupado por sucursal que la vista previa ("Por pedir").
export type PickupHistoryBranch = {
  branchId: number;
  branchName: string;
  pickups: PickupHistoryEntry[];
};

export type PickupHistoryResult = {
  today: string; // YYYY-MM-DD de negocio usado para separar programadas/pasadas
  scheduled: PickupHistoryBranch[]; // dentro de cada sucursal, la más próxima primero
  past: PickupHistoryBranch[]; // dentro de cada sucursal, la más reciente primero
};

// Sucursales por nombre (igual que groupEligibleShipments); conserva el orden
// de `entries` dentro de cada una.
export function groupPickupHistoryByBranch(entries: PickupHistoryEntry[]): PickupHistoryBranch[] {
  const branches = new Map<number, PickupHistoryBranch>();
  for (const entry of entries) {
    let branch = branches.get(entry.branchId);
    if (!branch) {
      branch = { branchId: entry.branchId, branchName: entry.branchName, pickups: [] };
      branches.set(entry.branchId, branch);
    }
    branch.pickups.push(entry);
  }
  return Array.from(branches.values()).sort((a, b) => a.branchName.localeCompare(b.branchName));
}

// pickupDate es @db.Date: Postgres guarda solo el día (el de negocio, porque
// se escribe con businessDateToUtcNoon) y Prisma lo regresa a medianoche UTC.
// Pasarlo por la zona de CDMX lo correría al día anterior, así que el día se
// lee en UTC.
function pickupDateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function toPickupHistoryEntry(row: PickupHistoryRow, today: string): PickupHistoryEntry {
  const date = pickupDateKey(row.pickupDate);
  return {
    pickupRequestId: row.id,
    branchId: row.branchId,
    branchName: row.branch.name,
    carrier: row.carrier,
    // Hoy cuenta como programada: la paquetería aún puede pasar.
    status: date >= today ? "SCHEDULED" : "PAST",
    window: { date, timeFrom: row.pickupTimeFrom, timeTo: row.pickupTimeTo, sameDay: date === today },
    pickupNumber: row.pickupNumber,
    cost: row.cost == null ? null : Number(row.cost),
    totalPackages: row.totalPackages,
    totalWeightKg: Number(row.totalWeightKg),
    requestedAt: row.requestedAt.toISOString(),
    shipments: row.shipments.map((shipment) => ({
      shipmentId: shipment.id,
      orderId: shipment.order.id,
      trackingNumber: shipment.trackingNumber,
      packageCount: shipment.packageCount,
      weightKg: roundKg(shipment.packages.reduce((sum, pkg) => sum + Number(pkg.weightKg), 0)),
    })),
  };
}

export async function listPickupHistory(
  authUser: ShippingAuthUser,
  deps: PickupRequestDeps = defaultDeps()
): Promise<PickupHistoryResult> {
  assertPickupRole(authUser);
  const branchIds = await accessibleBranchIdsOrAll(authUser, deps);
  const today = todayBusinessDateKey(deps.now());

  const rows = await deps.prisma.pickupRequest.findMany({
    where: branchIds ? { branchId: { in: branchIds } } : {},
    orderBy: [{ pickupDate: "asc" }, { id: "asc" }],
    select: PICKUP_HISTORY_SELECT,
  });

  // Orden ascendente por (fecha, id); las pasadas se invierten.
  const entries = rows
    .map((row) => toPickupHistoryEntry(row, today))
    .sort((a, b) => a.window.date.localeCompare(b.window.date) || a.pickupRequestId - b.pickupRequestId);
  return {
    today,
    scheduled: groupPickupHistoryByBranch(entries.filter((entry) => entry.status === "SCHEDULED")),
    past: groupPickupHistoryByBranch(entries.filter((entry) => entry.status === "PAST").reverse()),
  };
}

// ---------- Solicitud (POST) ----------

export type PickupRequestResult = {
  pickupRequestId: number;
  branchId: number;
  carrier: string;
  // La ventana que Envia ACEPTÓ (la que queda en PickupRequest).
  window: PickupWindow;
  // Fecha calculada originalmente; difiere de window.date si la paquetería
  // rechazó ese día (1139) y se avanzó al siguiente día hábil.
  requestedDate: string;
  dateShifted: boolean;
  // Fechas que la paquetería rechazó con 1139, en orden.
  rejectedDates: string[];
  pickupNumber: string | null;
  cost: number | null;
  totalPackages: number;
  totalWeightKg: number;
  shipmentIds: number[];
};

export async function requestPickupForGroup(
  authUser: ShippingAuthUser,
  input: { branchId: number; carrier: string },
  deps: PickupRequestDeps = defaultDeps()
): Promise<PickupRequestResult> {
  assertPickupRole(authUser);

  const branchId = Number(input?.branchId);
  const carrier = typeof input?.carrier === "string" ? input.carrier.trim() : "";
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new ShippingError("branchId inválido", 400, "INVALID_BRANCH_ID");
  }
  if (!carrier) {
    throw new ShippingError("carrier es requerido", 400, "CARRIER_REQUIRED");
  }

  const branchIds = await accessibleBranchIdsOrAll(authUser, deps);
  if (branchIds && !branchIds.includes(branchId)) {
    throw new ShippingError("No autorizado para esta sucursal", 403, "SHIPPING_FORBIDDEN");
  }

  // Antes de tocar Envia: si la paquetería no recolecta (o no se pudo
  // verificar), no se intenta.
  const support = pickupSupportFor(carrier, await loadPickupCarriers(deps));
  if (support === "UNSUPPORTED") {
    throw new ShippingError(
      `La paquetería "${carrier}" no permite solicitar recolección por Envia. Lleva los paquetes a una sucursal de la paquetería.`,
      400,
      "PICKUP_NOT_SUPPORTED"
    );
  }
  if (support === "UNKNOWN") {
    throw new ShippingError(
      "No se pudo verificar con Envia si la paquetería permite recolección. Intenta de nuevo en unos minutos.",
      502,
      "PICKUP_SUPPORT_UNKNOWN"
    );
  }

  const branch = await deps.prisma.branch.findUnique({
    where: { id: branchId },
    select: {
      id: true,
      name: true,
      shippingOrigin: {
        select: {
          contactName: true,
          phone: true,
          street: true,
          exteriorNumber: true,
          interiorNumber: true,
          neighborhood: true,
          city: true,
          state: true,
          zipCode: true,
          country: true,
        },
      },
    },
  });
  if (!branch) throw new ShippingError("Sucursal no encontrada", 404, "BRANCH_NOT_FOUND");
  if (!branch.shippingOrigin) {
    throw new ShippingError(
      `Falta configurar el origen de envío de la sucursal "${branch.name}"`,
      400,
      "BRANCH_ORIGIN_MISSING"
    );
  }
  const origin = originToEnviaAddress(branch.shippingOrigin, branch.name);

  // Mismo patrón que buyShipmentForOrder: TODO dentro de una transacción con
  // lock de las guías, para que dos clics casi simultáneos nunca pidan dos
  // recolecciones de las mismas guías. La lista de guías se arma AQUÍ, en
  // este momento — nunca a partir de ids mandados por el cliente.
  return deps.prisma.$transaction(
    async (tx: any) => {
      const candidates: EligibleShipmentRow[] = await tx.shipment.findMany({
        where: eligibleWhereFor([branchId], carrier),
        orderBy: { id: "asc" },
        select: ELIGIBLE_SHIPMENT_SELECT,
      });

      // El lock re-evalúa "pickupRequestId IS NULL" después de esperar: si
      // otra solicitud ya las tomó y comitió, quedan fuera.
      const candidateIds = candidates.map((shipment) => shipment.id);
      const locked: Array<{ id: number }> =
        candidateIds.length === 0
          ? []
          : await tx.$queryRaw`
              SELECT "id"
              FROM "Shipment"
              WHERE "id" IN (${Prisma.join(candidateIds)})
                AND "pickupRequestId" IS NULL
              FOR UPDATE
            `;
      const lockedIds = new Set(locked.map((row) => row.id));
      const included = candidates.filter((shipment) => lockedIds.has(shipment.id) && shipment.trackingNumber);

      if (included.length === 0) {
        throw new ShippingError(
          "Ya no hay guías pendientes de recolección para esta sucursal y paquetería",
          409,
          "NO_ELIGIBLE_SHIPMENTS"
        );
      }

      // Se recalcula al enviar: la vista previa pudo cruzar las 11:00.
      const requestedWindow = computePickupWindow(deps.now());
      const totalPackages = included.reduce((sum, shipment) => sum + shipment.packageCount, 0);
      const totalWeightKg = roundKg(included.reduce((sum, shipment) => sum + shipmentWeightKg(shipment), 0));

      // Si la paquetería bloquea ese día concreto (1139), se intenta el
      // siguiente día hábil, hasta MAX_PICKUP_DATE_RETRIES veces. Cualquier
      // otro rechazo (o el último 1139) sale de aquí con el mensaje real de
      // Envia y la transacción no escribe nada.
      let window = requestedWindow;
      const rejectedDates: string[] = [];
      let confirmation: EnviaPickupConfirmation;
      for (;;) {
        try {
          confirmation = await deps.requestPickup({
            origin,
            shipment: {
              type: 1,
              carrier,
              pickup: {
                date: window.date,
                timeFrom: window.timeFrom,
                timeTo: window.timeTo,
                totalPackages,
                // Guías compradas antes de ShipmentPackage no tienen cajas
                // registradas (peso 0); se manda 1 kg mínimo para no mandar 0.
                totalWeight: Math.max(totalWeightKg, 1),
                trackingNumbers: included.map((shipment) => shipment.trackingNumber!),
              },
            },
          });
          break;
        } catch (error) {
          if (enviaErrorCode(error) !== ENVIA_PICKUP_DAY_UNAVAILABLE_CODE) throw error;
          rejectedDates.push(window.date);
          if (rejectedDates.length > MAX_PICKUP_DATE_RETRIES) throw error;
          window = { ...window, date: nextPickupDate(window.date), sameDay: false };
        }
      }

      const pickupRequest = await tx.pickupRequest.create({
        data: {
          branchId,
          carrier,
          pickupDate: businessDateToUtcNoon(window.date),
          pickupTimeFrom: window.timeFrom,
          pickupTimeTo: window.timeTo,
          totalPackages,
          totalWeightKg: new Prisma.Decimal(String(totalWeightKg)),
          envioPickupId: confirmation.envioPickupId,
          pickupNumber: confirmation.pickupNumber,
          cost: confirmation.pickupFee == null ? null : new Prisma.Decimal(String(confirmation.pickupFee)),
          requestedById: authUser.userId,
        },
        select: { id: true },
      });

      await tx.shipment.updateMany({
        where: { id: { in: included.map((shipment) => shipment.id) } },
        data: { pickupRequestId: pickupRequest.id },
      });

      return {
        pickupRequestId: pickupRequest.id,
        branchId,
        carrier,
        window,
        requestedDate: requestedWindow.date,
        dateShifted: window.date !== requestedWindow.date,
        rejectedDates,
        pickupNumber: confirmation.pickupNumber,
        cost: confirmation.pickupFee,
        totalPackages,
        totalWeightKg,
        shipmentIds: included.map((shipment) => shipment.id),
      };
    },
    // Hasta 1 + MAX_PICKUP_DATE_RETRIES llamadas a Envia dentro de la transacción.
    { timeout: 60000, maxWait: 10000 }
  );
}
