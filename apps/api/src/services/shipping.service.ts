import fs from "fs";
import path from "path";
import { OrderFileType, OrderStage, Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  enviaClient,
  type EnviaAddress,
  type EnviaClient,
  type EnviaGeneratePayload,
  type EnviaQuotePayload,
  type EnviaRate,
} from "../lib/envia-client";
import {
  createTempFileName,
  getUploadTempDirSync,
  saveUploadedTempFile,
} from "./order-file-storage.service";
import {
  canAccessOrderByBranches,
  getAccessibleBranchIdsForUser,
} from "../lib/branchAccess";

export class ShippingError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message);
    this.name = "ShippingError";
  }
}

// Invariante único del total del pedido: el envío se suma SIN IVA sobre el
// total de producto. Lo usan tanto la compra de guía como los dos caminos de
// recálculo de updateOrder, para que editar items nunca borre el envío.
export function composeOrderTotalWithShipping(
  subtotalBeforeTax: Prisma.Decimal,
  ivaAmount: Prisma.Decimal,
  shippingCost: Prisma.Decimal
): Prisma.Decimal {
  return subtotalBeforeTax.add(ivaAmount).add(shippingCost);
}

export type ShippingAuthUser = {
  userId: number;
  role: string;
  branchId?: number | null;
};

export type ShippingDimensions = {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

export type BuyShipmentInput = {
  packages: ShippingDimensions[];
  carrier: string;
  service: string;
};

export const MAX_PACKAGES_PER_SHIPMENT = 5;

const QUOTE_ROLES = ["ADMIN", "STAFF", "COUNTER", "MULTI_COUNTER"];
// COUNTER/MULTI_COUNTER son quienes crean los pedidos del día a día y
// necesitan poder comprar la guía ahí mismo, no solo cotizarla.
export const BUY_ROLES = ["ADMIN", "STAFF", "COUNTER", "MULTI_COUNTER"];

type OrderAddressRow = {
  recipientName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
  references: string | null;
};

export type BranchOriginRow = {
  contactName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
};

type BranchForOriginRow = {
  id: number;
  name: string;
  shippingOrigin: BranchOriginRow | null;
};

type ShippingOrderRow = {
  id: number;
  branchId: number;
  pickupBranchId: number;
  shippingType: string;
  stage: OrderStage;
  subtotalBeforeTax: Prisma.Decimal;
  ivaAmount: Prisma.Decimal;
  total: Prisma.Decimal;
  shippingCost: Prisma.Decimal;
  shippingAddress: OrderAddressRow | null;
  branch: { id: number; name: string; shippingOrigin: BranchOriginRow | null };
};

export type ShippingPrismaClient = {
  order: {
    findUnique: (args: any) => Promise<ShippingOrderRow | null>;
  };
  branch: {
    findUnique: (args: any) => Promise<BranchForOriginRow | null>;
  };
  shipment: {
    findFirst: (args: any) => Promise<any | null>;
    update: (args: any) => Promise<any>;
  };
  $transaction: <T>(
    fn: (tx: any) => Promise<T>,
    options?: { timeout?: number; maxWait?: number }
  ) => Promise<T>;
};

export type SaveLabelFile = (args: {
  orderId: number;
  pdf: Buffer;
  originalName: string;
}) => Promise<{ storedName: string; relativePath: string }>;

export type ShippingDeps = {
  prisma: ShippingPrismaClient;
  envia: EnviaClient;
  saveLabelFile: SaveLabelFile;
};

// Reutiliza exactamente el mecanismo de almacenamiento de OrderFile ya
// existente: escribe el PDF en el directorio temporal y lo mueve con
// saveUploadedTempFile (misma validación de rutas, mismo volumen).
const defaultSaveLabelFile: SaveLabelFile = async ({ orderId, pdf, originalName }) => {
  const tempPath = path.join(getUploadTempDirSync(), createTempFileName());
  await fs.promises.writeFile(tempPath, pdf);
  try {
    return await saveUploadedTempFile({ tempPath, orderId, orderItemId: null, originalName });
  } catch (error) {
    await fs.promises.unlink(tempPath).catch(() => undefined);
    throw error;
  }
};

function defaultDeps(): ShippingDeps {
  return {
    prisma: prisma as unknown as ShippingPrismaClient,
    envia: enviaClient,
    saveLabelFile: defaultSaveLabelFile,
  };
}

const ORDER_SELECT = {
  id: true,
  branchId: true,
  pickupBranchId: true,
  shippingType: true,
  stage: true,
  subtotalBeforeTax: true,
  ivaAmount: true,
  total: true,
  shippingCost: true,
  shippingAddress: {
    select: {
      recipientName: true,
      phone: true,
      street: true,
      exteriorNumber: true,
      interiorNumber: true,
      neighborhood: true,
      city: true,
      state: true,
      zipCode: true,
      country: true,
      references: true,
    },
  },
  branch: {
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
  },
} as const;

const BRANCH_ORIGIN_SELECT = {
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
} as const;

function assertRole(role: string, allowed: string[]) {
  if (!allowed.includes(role)) {
    throw new ShippingError("No autorizado para esta acción de envío", 403, "SHIPPING_FORBIDDEN");
  }
}

async function assertOrderAccess(authUser: ShippingAuthUser, order: ShippingOrderRow) {
  if (authUser.role === "ADMIN") return;

  const accessibleBranchIds = await getAccessibleBranchIdsForUser(authUser);
  if (accessibleBranchIds.length === 0) {
    throw new ShippingError("Usuario sin sucursal asignada", 403, "NO_BRANCH_ASSIGNED");
  }

  if (authUser.role === "COUNTER" || authUser.role === "MULTI_COUNTER") {
    if (!accessibleBranchIds.includes(order.branchId)) {
      throw new ShippingError("No autorizado para este pedido", 403, "SHIPPING_FORBIDDEN");
    }
    return;
  }

  if (
    !canAccessOrderByBranches(
      authUser.role,
      accessibleBranchIds,
      order.branchId,
      order.pickupBranchId
    )
  ) {
    throw new ShippingError("No autorizado para este pedido", 403, "SHIPPING_FORBIDDEN");
  }
}

async function assertBranchAccess(authUser: ShippingAuthUser, branchId: number) {
  if (authUser.role === "ADMIN") return;

  const accessibleBranchIds = await getAccessibleBranchIdsForUser(authUser);
  if (accessibleBranchIds.length === 0) {
    throw new ShippingError("Usuario sin sucursal asignada", 403, "NO_BRANCH_ASSIGNED");
  }
  if (!accessibleBranchIds.includes(branchId)) {
    throw new ShippingError("No autorizado para esta sucursal", 403, "SHIPPING_FORBIDDEN");
  }
}

function assertPositive(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ShippingError(`${label} debe ser mayor a 0`, 400, "INVALID_DIMENSIONS");
  }
  return parsed;
}

function normalizeDimensions(input: ShippingDimensions): ShippingDimensions {
  return {
    weightKg: assertPositive(input?.weightKg, "El peso"),
    lengthCm: assertPositive(input?.lengthCm, "El largo"),
    widthCm: assertPositive(input?.widthCm, "El ancho"),
    heightCm: assertPositive(input?.heightCm, "El alto"),
  };
}

// Envia acepta varias cajas en una sola guía (packages[]); el panel de
// Pedidos Activos permite hasta MAX_PACKAGES_PER_SHIPMENT.
function normalizePackages(input: ShippingDimensions[]): ShippingDimensions[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ShippingError("Se requiere al menos un paquete", 400, "INVALID_DIMENSIONS");
  }
  if (input.length > MAX_PACKAGES_PER_SHIPMENT) {
    throw new ShippingError(
      `Máximo ${MAX_PACKAGES_PER_SHIPMENT} paquetes por guía`,
      400,
      "TOO_MANY_PACKAGES"
    );
  }
  if (input.length === 1) return [normalizeDimensions(input[0])];

  return input.map((dimensions, index) => {
    try {
      return normalizeDimensions(dimensions);
    } catch (error) {
      if (error instanceof ShippingError) {
        throw new ShippingError(`Paquete ${index + 1}: ${error.message}`, error.status, error.code);
      }
      throw error;
    }
  });
}

function assertShippableOrder(order: ShippingOrderRow) {
  if (order.shippingType !== "DELIVERY") {
    throw new ShippingError(
      "El pedido no es de tipo envío a domicilio (DELIVERY)",
      400,
      "ORDER_NOT_DELIVERY"
    );
  }
  if (!order.branch.shippingOrigin) {
    throw new ShippingError(
      `Falta configurar el origen de envío de la sucursal "${order.branch.name}"`,
      400,
      "BRANCH_ORIGIN_MISSING"
    );
  }
  if (!order.shippingAddress) {
    throw new ShippingError(
      "El pedido no tiene dirección de envío",
      400,
      "ORDER_ADDRESS_MISSING"
    );
  }
  if (order.stage !== OrderStage.READY) {
    throw new ShippingError(
      "El pedido debe estar en estado \"Listo\" para cotizar o comprar su envío con medidas reales",
      400,
      "ORDER_NOT_READY"
    );
  }
}

export function originToEnviaAddress(origin: BranchOriginRow, branchName: string): EnviaAddress {
  return {
    name: origin.contactName,
    company: branchName,
    phone: origin.phone,
    street: origin.street,
    number: origin.exteriorNumber,
    district: origin.neighborhood,
    city: origin.city,
    state: origin.state,
    country: origin.country,
    postalCode: origin.zipCode,
    ...(origin.interiorNumber ? { reference: `Interior ${origin.interiorNumber}` } : {}),
  };
}

function addressToEnviaAddress(address: OrderAddressRow): EnviaAddress {
  const referenceParts = [
    address.interiorNumber ? `Interior ${address.interiorNumber}` : null,
    address.references,
  ].filter((part): part is string => !!part && part.trim().length > 0);

  return {
    name: address.recipientName,
    phone: address.phone,
    street: address.street,
    number: address.exteriorNumber,
    district: address.neighborhood,
    city: address.city,
    state: address.state,
    country: address.country,
    postalCode: address.zipCode,
    ...(referenceParts.length > 0 ? { reference: referenceParts.join(" · ") } : {}),
  };
}

// El valor declarado total se reparte entre las cajas (cada una se asegura
// por su parte), redondeado a centavos y con el residuo en la última para
// que la suma sea exactamente el total.
function splitDeclaredValue(declaredValue: number, count: number): number[] {
  const total = Number.isFinite(declaredValue) && declaredValue > 0 ? declaredValue : 1;
  if (count === 1) return [total];
  const totalCents = Math.round(total * 100);
  const baseCents = Math.floor(totalCents / count);
  return Array.from({ length: count }, (_, index) =>
    (index === count - 1 ? totalCents - baseCents * (count - 1) : baseCents) / 100
  ).map((value) => (value > 0 ? value : 0.01));
}

function buildPackagesFromDimensions(
  content: string,
  declaredValue: number,
  packages: ShippingDimensions[]
) {
  const declaredValues = splitDeclaredValue(declaredValue, packages.length);
  return packages.map((dimensions, index) => ({
    type: "box" as const,
    content,
    amount: 1,
    declaredValue: declaredValues[index],
    weight: dimensions.weightKg,
    weightUnit: "KG" as const,
    lengthUnit: "CM" as const,
    dimensions: {
      length: dimensions.lengthCm,
      width: dimensions.widthCm,
      height: dimensions.heightCm,
    },
  }));
}

function buildQuotePayloadFromParts(
  origin: EnviaAddress,
  destination: EnviaAddress,
  content: string,
  declaredValue: number,
  packages: ShippingDimensions[]
): EnviaQuotePayload {
  return {
    origin,
    destination,
    packages: buildPackagesFromDimensions(content, declaredValue, packages),
    shipment: { type: 1 },
    settings: { currency: "MXN" },
  };
}

function buildQuotePayload(
  order: ShippingOrderRow,
  packages: ShippingDimensions[]
): EnviaQuotePayload {
  // El valor declarado usa el subtotal de producto (sin IVA ni envío).
  return buildQuotePayloadFromParts(
    originToEnviaAddress(order.branch.shippingOrigin!, order.branch.name),
    addressToEnviaAddress(order.shippingAddress!),
    `Pedido #${order.id}`,
    Number(order.subtotalBeforeTax),
    packages
  );
}

async function loadOrderForShipping(
  deps: ShippingDeps,
  orderId: number
): Promise<ShippingOrderRow> {
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new ShippingError("orderId inválido", 400, "INVALID_ORDER_ID");
  }

  const order = await deps.prisma.order.findUnique({
    where: { id: orderId },
    select: ORDER_SELECT,
  });

  if (!order) {
    throw new ShippingError("Pedido no encontrado", 404, "ORDER_NOT_FOUND");
  }

  return order;
}

async function loadBranchOriginForShipping(
  deps: ShippingDeps,
  branchId: number
): Promise<BranchForOriginRow> {
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new ShippingError("branchId inválido", 400, "INVALID_BRANCH_ID");
  }

  const branch = await deps.prisma.branch.findUnique({
    where: { id: branchId },
    select: BRANCH_ORIGIN_SELECT,
  });

  if (!branch) {
    throw new ShippingError("Sucursal no encontrada", 404, "BRANCH_NOT_FOUND");
  }

  return branch;
}

export type QuotedRate = {
  carrier: string;
  carrierDescription: string | null;
  service: string;
  serviceDescription: string | null;
  deliveryEstimate: string | null;
  deliveryDate: string | null;
  price: number;
  currency: string;
};

function toQuotedRate(rate: EnviaRate): QuotedRate {
  return {
    carrier: rate.carrier,
    carrierDescription: rate.carrierDescription ?? null,
    service: rate.service,
    serviceDescription: rate.serviceDescription ?? null,
    deliveryEstimate: rate.deliveryEstimate ?? null,
    deliveryDate: rate.deliveryDate?.date ?? null,
    price: rate.totalPrice,
    currency: rate.currency ?? "MXN",
  };
}

// Códigos de paquetería (en minúsculas, tal como los espera `shipment.carrier`
// en /ship/rate/) para envíos nacionales en México — respaldo cuando
// GET /available-carrier/MX/0 no se puede consultar. Verificados contra el
// sandbox real: fedex/dhl/estafeta/paquetexpress/ups/coordinadora devuelven
// tarifa; el resto son códigos igualmente reconocidos por la API (pasan la
// validación de "carrier" y llegan a validar cobertura de ruta), solo que
// sin cobertura para la ruta de prueba usada — se incluyen porque sí pueden
// tener cobertura en la ruta real del staff.
const FALLBACK_MX_CARRIERS = [
  "fedex",
  "dhl",
  "estafeta",
  "paquetexpress",
  "ups",
  "ampm",
  "afimex",
  "almex",
  "coordinadora",
  "entrega",
  "tresguerras",
];

// /ship/rate/ exige un carrier explícito por solicitud (Envia no cotiza
// "todas las paqueterías" en una sola llamada) — así que se pide la lista de
// paqueterías activas una vez y se lanza una cotización por cada una EN
// PARALELO (Promise.allSettled, nunca secuencial: el staff está esperando en
// el mostrador). Una paquetería que falla simplemente se excluye del
// resultado; solo se propaga un error si TODAS fallan.
async function quoteAcrossActiveCarriers(
  deps: ShippingDeps,
  buildPayloadForCarrier: (carrier: string) => EnviaQuotePayload
): Promise<EnviaRate[]> {
  let carriers: string[];
  try {
    carriers = await deps.envia.getAvailableCarriers();
  } catch (error) {
    // La consulta de paqueterías es un paso previo, no la cotización en sí:
    // si truena (404, red, timeout, lo que sea), no debe tumbar todo el
    // flujo — se sigue intentando con un respaldo fijo conocido para México.
    console.warn(
      "No se pudo consultar GET /available-carrier/MX/0, usando lista de respaldo de paqueterías MX:",
      error instanceof Error ? error.message : error
    );
    carriers = FALLBACK_MX_CARRIERS;
  }

  if (carriers.length === 0) {
    throw new ShippingError(
      "No hay paqueterías activas configuradas en Envia.com",
      502,
      "NO_ACTIVE_CARRIERS"
    );
  }

  const outcomes = await Promise.allSettled(
    carriers.map((carrier) => deps.envia.quoteShipment(buildPayloadForCarrier(carrier)))
  );

  const rates: EnviaRate[] = [];
  let firstError: unknown = null;
  for (const outcome of outcomes) {
    if (outcome.status === "fulfilled") {
      rates.push(...outcome.value);
    } else if (!firstError) {
      firstError = outcome.reason;
    }
  }

  if (rates.length === 0 && firstError) {
    throw firstError;
  }

  return rates;
}

export async function quoteShipmentForOrder(
  orderId: number,
  input: ShippingDimensions[],
  authUser: ShippingAuthUser,
  deps: ShippingDeps = defaultDeps()
): Promise<{ orderId: number; rates: QuotedRate[] }> {
  assertRole(authUser.role, QUOTE_ROLES);
  const packages = normalizePackages(input);

  const order = await loadOrderForShipping(deps, orderId);
  await assertOrderAccess(authUser, order);
  assertShippableOrder(order);

  const basePayload = buildQuotePayload(order, packages);
  const rates = await quoteAcrossActiveCarriers(deps, (carrier) => ({
    ...basePayload,
    shipment: { type: 1, carrier },
  }));

  return {
    orderId: order.id,
    rates: rates.map(toQuotedRate),
  };
}

export type DraftDestinationInput = {
  recipientName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber?: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
  country?: string;
  references?: string | null;
};

export type QuoteDraftInput = ShippingDimensions & {
  branchId: number;
  destination: DraftDestinationInput;
};

const DESTINATION_REQUIRED_FIELDS: Array<[keyof DraftDestinationInput, string]> = [
  ["recipientName", "Nombre de quien recibe"],
  ["phone", "Teléfono de contacto"],
  ["street", "Calle"],
  ["exteriorNumber", "Número exterior"],
  ["neighborhood", "Colonia"],
  ["city", "Ciudad"],
  ["state", "Estado"],
  ["zipCode", "Código postal"],
];

// Misma validación que el pedido ya guardado (ver validateShippingAddress en
// NewOrder.tsx), aplicada aquí a una dirección que todavía no existe en la
// base de datos, para poder cotizar antes de crear el pedido.
function destinationToOrderAddressRow(destination: DraftDestinationInput): OrderAddressRow {
  for (const [field, label] of DESTINATION_REQUIRED_FIELDS) {
    const value = destination?.[field];
    if (typeof value !== "string" || !value.trim()) {
      throw new ShippingError(`${label} es requerido`, 400, "DESTINATION_ADDRESS_INCOMPLETE");
    }
  }

  return {
    recipientName: destination.recipientName.trim(),
    phone: destination.phone.trim(),
    street: destination.street.trim(),
    exteriorNumber: destination.exteriorNumber.trim(),
    interiorNumber: destination.interiorNumber?.trim() || null,
    neighborhood: destination.neighborhood.trim(),
    city: destination.city.trim(),
    state: destination.state.trim(),
    zipCode: destination.zipCode.trim(),
    country: destination.country?.trim() || "MX",
    references: destination.references?.trim() || null,
  };
}

// Cotiza sin un Order existente: usada por NewOrder.tsx para mostrar tarifas
// mientras el staff todavía está armando el pedido. No lee ni escribe Order
// alguno — a diferencia de quoteShipmentForOrder, que sí depende de uno ya
// creado. El valor declarado del paquete usa el default (1) porque aún no
// hay subtotal de pedido calculado.
export async function quoteShipmentForAddresses(
  input: QuoteDraftInput,
  authUser: ShippingAuthUser,
  deps: ShippingDeps = defaultDeps()
): Promise<{ rates: QuotedRate[] }> {
  assertRole(authUser.role, QUOTE_ROLES);
  const dimensions = normalizeDimensions(input);
  await assertBranchAccess(authUser, input.branchId);

  const branch = await loadBranchOriginForShipping(deps, input.branchId);
  if (!branch.shippingOrigin) {
    throw new ShippingError(
      `Falta configurar el origen de envío de la sucursal "${branch.name}"`,
      400,
      "BRANCH_ORIGIN_MISSING"
    );
  }

  const destinationRow = destinationToOrderAddressRow(input.destination);

  const basePayload = buildQuotePayloadFromParts(
    originToEnviaAddress(branch.shippingOrigin, branch.name),
    addressToEnviaAddress(destinationRow),
    "Pedido nuevo (cotización previa)",
    1,
    [dimensions]
  );

  const rates = await quoteAcrossActiveCarriers(deps, (carrier) => ({
    ...basePayload,
    shipment: { type: 1, carrier },
  }));

  return { rates: rates.map(toQuotedRate) };
}

export type ShipmentPackageInfo = {
  packageIndex: number;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  trackingNumber: string | null;
};

export type PurchasedShipment = {
  id: number;
  orderId: number;
  carrier: string;
  service: string;
  envioShipmentId: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  cost: number;
  status: ShipmentStatus;
  orderFileId: number | null;
  packageCount: number;
  packages: ShipmentPackageInfo[];
  purchasedAt: Date;
};

const SHIPMENT_SELECT = {
  id: true,
  orderId: true,
  carrier: true,
  service: true,
  envioShipmentId: true,
  trackingNumber: true,
  trackingUrl: true,
  cost: true,
  status: true,
  orderFileId: true,
  packageCount: true,
  packages: {
    orderBy: { packageIndex: "asc" },
    select: {
      packageIndex: true,
      weightKg: true,
      lengthCm: true,
      widthCm: true,
      heightCm: true,
      trackingNumber: true,
    },
  },
  purchasedAt: true,
} as const;

function serializeShipment(shipment: any): PurchasedShipment {
  return {
    ...shipment,
    cost: Number(shipment.cost),
    packages: (shipment.packages ?? []).map((pkg: any) => ({
      packageIndex: pkg.packageIndex,
      weightKg: Number(pkg.weightKg),
      lengthCm: Number(pkg.lengthCm),
      widthCm: Number(pkg.widthCm),
      heightCm: Number(pkg.heightCm),
      trackingNumber: pkg.trackingNumber ?? null,
    })),
  };
}

export async function buyShipmentForOrder(
  orderId: number,
  input: BuyShipmentInput,
  authUser: ShippingAuthUser,
  deps: ShippingDeps = defaultDeps()
): Promise<{ shipment: PurchasedShipment; shippingCost: string; total: string }> {
  assertRole(authUser.role, BUY_ROLES);
  const packages = normalizePackages(input?.packages);

  if (!input?.carrier?.trim()) {
    throw new ShippingError("carrier es requerido", 400, "CARRIER_REQUIRED");
  }
  if (!input?.service?.trim()) {
    throw new ShippingError("service es requerido", 400, "SERVICE_REQUIRED");
  }

  const order = await loadOrderForShipping(deps, orderId);
  await assertOrderAccess(authUser, order);
  assertShippableOrder(order);

  // TODO el flujo que puede duplicar dinero real queda dentro de UNA sola
  // transacción: lock del Order primero, re-chequeo de guía existente bajo
  // ese lock, y solo si pasa ese chequeo se llama a Envia. Dos compras
  // casi simultáneas para el mismo pedido se serializan por el
  // SELECT ... FOR UPDATE: la segunda espera a que la primera termine
  // (commit o rollback) antes de poder re-chequear, así que nunca ve
  // "sin guía" dos veces. Esto mantiene el lock (y la conexión) ocupados
  // mientras dura la llamada HTTP a Envia + la descarga del PDF; para una
  // acción manual, de baja frecuencia y con confirmación explícita, es un
  // trade-off aceptado a cambio de que comprar dos guías sea imposible.
  const result = await deps.prisma.$transaction(
    async (tx: any) => {
      // Mismo patrón de bloqueo que uploadOrderFile.
      const locked = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id"
        FROM "Order"
        WHERE "id" = ${order.id}
        FOR UPDATE
      `;
      if (locked.length !== 1) {
        throw new ShippingError("Pedido no encontrado", 404, "ORDER_NOT_FOUND");
      }

      // Re-chequeo bajo el lock: si otra compra ganó la carrera y ya
      // comitió, abortamos aquí, ANTES de llamar a Envia.
      const existing = await tx.shipment.findFirst({
        where: { orderId: order.id, status: ShipmentStatus.PURCHASED },
        select: { id: true },
      });
      if (existing) {
        throw new ShippingError(
          "El pedido ya tiene una guía comprada activa",
          409,
          "SHIPMENT_ALREADY_PURCHASED"
        );
      }

      const payload: EnviaGeneratePayload = {
        ...buildQuotePayload(order, packages),
        shipment: {
          type: 1,
          carrier: input.carrier.trim(),
          service: input.service.trim(),
        },
        // /ship/generate/ (a diferencia de /ship/rate/) exige printFormat +
        // printSize en settings — verificado contra el sandbox real:
        // "Required property missing: printSize/printFormat". /ship/rate/
        // nunca los pide, así que se agregan solo aquí, no en
        // buildQuotePayload (que también usa la cotización).
        settings: { currency: "MXN", printFormat: "PDF", printSize: "STOCK_4X6" },
      };

      const generated = await deps.envia.generateShipment(payload);

      const trackingNumber =
        generated.trackingNumber ??
        (Array.isArray(generated.trackingNumbers) ? generated.trackingNumbers[0] : null) ??
        null;

      let labelFile: { storedName: string; relativePath: string; sizeBytes: number } | null = null;
      if (generated.label) {
        const pdf = await deps.envia.downloadLabel(generated.label);
        const saved = await deps.saveLabelFile({
          orderId: order.id,
          pdf,
          originalName: `guia-${trackingNumber ?? generated.shipmentId}.pdf`,
        });
        labelFile = { ...saved, sizeBytes: pdf.length };
      }

      const cost = new Prisma.Decimal(String(generated.totalPrice ?? 0));

      let orderFileId: number | null = null;
      if (labelFile) {
        const createdFile = await tx.orderFile.create({
          data: {
            orderId: order.id,
            orderItemId: null,
            type: OrderFileType.SHIPPING_LABEL,
            originalName: `guia-${trackingNumber ?? generated.shipmentId}.pdf`,
            storedName: labelFile.storedName,
            relativePath: labelFile.relativePath,
            mimeType: "application/pdf",
            sizeBytes: labelFile.sizeBytes,
            uploadedById: authUser.userId,
          },
          select: { id: true },
        });
        orderFileId = createdFile.id;
      }

      const shipment = await tx.shipment.create({
        data: {
          orderId: order.id,
          carrier: generated.carrier ?? input.carrier.trim(),
          service: generated.service ?? input.service.trim(),
          envioShipmentId: String(generated.shipmentId),
          trackingNumber,
          trackingUrl: generated.trackUrl ?? null,
          cost,
          status: ShipmentStatus.PURCHASED,
          orderFileId,
          packageCount: packages.length,
          // Una guía para todas las cajas: Envia regresa un solo
          // trackingNumber/PDF/precio; aquí se guardan las medidas reales de
          // cada caja para la recolección.
          packages: {
            create: packages.map((dimensions, index) => ({
              packageIndex: index + 1,
              weightKg: new Prisma.Decimal(String(dimensions.weightKg)),
              lengthCm: new Prisma.Decimal(String(dimensions.lengthCm)),
              widthCm: new Prisma.Decimal(String(dimensions.widthCm)),
              heightCm: new Prisma.Decimal(String(dimensions.heightCm)),
              trackingNumber: generated.packages?.[index]?.trackingNumber ?? trackingNumber,
            })),
          },
          purchasedById: authUser.userId,
        },
        select: SHIPMENT_SELECT,
      });

      // El envío se suma SIN IVA: subtotal y IVA del producto no se recalculan.
      const nextTotal = composeOrderTotalWithShipping(
        order.subtotalBeforeTax,
        order.ivaAmount,
        cost
      );

      await tx.order.update({
        where: { id: order.id },
        data: { shippingCost: cost, total: nextTotal },
      });

      return { shipment, nextTotal, cost };
    },
    { timeout: 30000, maxWait: 10000 }
  );

  return {
    shipment: serializeShipment(result.shipment),
    shippingCost: result.cost.toString(),
    total: result.nextTotal.toString(),
  };
}

export async function getActiveShipmentForOrder(
  orderId: number,
  authUser: ShippingAuthUser,
  deps: ShippingDeps = defaultDeps()
) {
  assertRole(authUser.role, QUOTE_ROLES);

  const order = await loadOrderForShipping(deps, orderId);
  await assertOrderAccess(authUser, order);

  const shipment = await deps.prisma.shipment.findFirst({
    where: { orderId: order.id, status: ShipmentStatus.PURCHASED },
    orderBy: { id: "desc" },
    select: SHIPMENT_SELECT,
  });

  return {
    orderId: order.id,
    shippingCost: order.shippingCost.toString(),
    shipment: shipment ? serializeShipment(shipment) : null,
  };
}

export type CancelShipmentResult =
  | { attempted: false }
  | { attempted: true; cancelled: true }
  | { attempted: true; cancelled: false; reason: string };

// Núcleo compartido: intenta cancelar EN ENVIA (nunca toca la base de
// datos). Nunca lanza: un rechazo de Envia (guía ya recogida, fuera de la
// ventana de tiempo permitida, ya cancelada, etc.) o cualquier otra falla de
// la llamada se regresa como motivo, para que quien llama decida qué
// mostrar — pero jamás bloquea ni revierte la cancelación/borrado del
// pedido en SIGNA, que ya es independiente y definitivo en este punto.
async function attemptEnviaCancellation(
  carrier: string,
  trackingNumber: string | null,
  deps: ShippingDeps
): Promise<{ cancelled: boolean; reason?: string }> {
  if (!trackingNumber) {
    // No debería pasar (la compra siempre guarda trackingNumber), pero sin
    // él no hay nada que cancelar en Envia.
    return { cancelled: false, reason: "La guía comprada no tiene número de rastreo registrado" };
  }

  try {
    const result = await deps.envia.cancelShipment(carrier, trackingNumber);
    if (!result.cancelled) {
      return { cancelled: false, reason: "Envia.com no confirmó la cancelación de la guía" };
    }
    return { cancelled: true };
  } catch (error) {
    return {
      cancelled: false,
      reason:
        error instanceof Error ? error.message : "Error desconocido cancelando la guía en Envia.com",
    };
  }
}

// Usada por cancelOrder: busca el Shipment activo del pedido (que todavía
// existe — cancelOrder nunca borra filas), intenta cancelarlo en Envia, y si
// Envia confirma, marca el Shipment como CANCELLED aquí también. Tampoco
// requiere authUser: cancelOrder ya validó el rol antes de llegar aquí.
export async function cancelShipmentForOrder(
  orderId: number,
  deps: ShippingDeps = defaultDeps()
): Promise<CancelShipmentResult> {
  const shipment = await deps.prisma.shipment.findFirst({
    where: { orderId, status: ShipmentStatus.PURCHASED },
    select: { id: true, carrier: true, trackingNumber: true },
  });

  if (!shipment) {
    return { attempted: false };
  }

  const outcome = await attemptEnviaCancellation(shipment.carrier, shipment.trackingNumber, deps);
  if (!outcome.cancelled) {
    return { attempted: true, cancelled: false, reason: outcome.reason! };
  }

  await deps.prisma.shipment.update({
    where: { id: shipment.id },
    data: { status: ShipmentStatus.CANCELLED },
  });

  return { attempted: true, cancelled: true };
}

// Usada por deleteOrder (borrado permanente): a diferencia de cancelOrder,
// el Shipment ya NO existe para cuando esta función se llama — el borrado
// duro del Order lo arrastra en cascada junto con todo lo demás. Por eso
// deleteOrder debe leer el Shipment activo ANTES de su transacción (lectura
// simple, sin lock) y pasarlo aquí; esta función solo le avisa a Envia, sin
// tocar la base de datos (no hay fila que actualizar).
export async function cancelKnownEnviaShipment(
  shipment: { carrier: string; trackingNumber: string | null },
  deps: ShippingDeps = defaultDeps()
): Promise<CancelShipmentResult> {
  const outcome = await attemptEnviaCancellation(shipment.carrier, shipment.trackingNumber, deps);
  return outcome.cancelled
    ? { attempted: true, cancelled: true }
    : { attempted: true, cancelled: false, reason: outcome.reason! };
}
