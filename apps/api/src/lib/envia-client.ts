// Cliente HTTP delgado para la API de envíos de Envia.com.
// Usa fetch nativo (Node 20+), sin dependencias nuevas.
//
// Endpoints usados (ver docs.envia.com):
//   POST {ENVIA_API_BASE_URL}/ship/rate/           -> cotización de tarifas
//   POST {ENVIA_API_BASE_URL}/ship/generate/       -> compra/generación de guía
//   POST {ENVIA_API_BASE_URL}/ship/cancel/         -> cancelación de guía (confirmado contra sandbox: body { carrier, trackingNumber })
//   GET  {ENVIA_API_BASE_URL}/available-carrier/MX/0 -> paqueterías activas (envíos nacionales)
//   GET  {ENVIA_QUERIES_BASE_URL}/guide/{trackingNumber} -> estado de una guía (otro host: queries.*)
//   GET  {ENVIA_QUERIES_BASE_URL}/carrier-action?country_code=MX -> acciones por paquetería (¿soporta recolección?)
//   POST {ENVIA_API_BASE_URL}/ship/pickup/         -> solicitud de recolección
// Auth: header `Authorization: Bearer ${ENVIA_API_TOKEN}` (misma cuenta para las tres).

export class EnviaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly responseBody?: unknown
  ) {
    super(message);
    this.name = "EnviaApiError";
  }
}

// Envia rechaza con HTTP 200 y { meta: "error", error: { code: 1139,
// description, message } } (visto en /ship/pickup/ del sandbox); sendToEnvia
// lo convierte en EnviaApiError(message, 422, body), así que el código
// numérico vive en responseBody.error.code.
export function enviaErrorCode(error: unknown): number | null {
  if (!(error instanceof EnviaApiError)) return null;
  const body = error.responseBody as { error?: { code?: unknown } } | null | undefined;
  const code = body && typeof body === "object" ? body.error?.code : undefined;
  return typeof code === "number" && Number.isFinite(code) ? code : null;
}

export class EnviaConfigurationError extends Error {
  readonly status = 500;

  constructor(message: string) {
    super(message);
    this.name = "EnviaConfigurationError";
  }
}

export type EnviaAddress = {
  name: string;
  company?: string;
  email?: string;
  phone: string;
  street: string;
  number?: string;
  district?: string;
  city: string;
  state: string;
  country: string;
  postalCode: string;
  reference?: string;
};

export type EnviaPackage = {
  type: "box" | "envelope" | "pallet";
  content: string;
  amount: number;
  declaredValue: number;
  weight: number;
  weightUnit: "KG" | "LB";
  lengthUnit: "CM" | "IN";
  dimensions: {
    length: number;
    width: number;
    height: number;
  };
};

export type EnviaQuotePayload = {
  origin: EnviaAddress;
  destination: EnviaAddress;
  packages: EnviaPackage[];
  shipment: {
    type: number;
    carrier?: string;
    service?: string;
  };
  settings?: {
    currency?: string;
    printFormat?: string;
    printSize?: string;
    comments?: string;
  };
};

export type EnviaGeneratePayload = EnviaQuotePayload & {
  shipment: {
    type: number;
    carrier: string;
    service: string;
  };
};

// Subconjunto de la respuesta de /ship/rate/ que realmente consumimos.
export type EnviaRate = {
  carrier: string;
  carrierDescription?: string;
  service: string;
  serviceDescription?: string;
  deliveryEstimate?: string;
  deliveryDate?: { date?: string; dateDifference?: number; timeUnit?: string } | null;
  totalPrice: number;
  currency?: string;
};

// Subconjunto de la respuesta de /ship/generate/ que realmente consumimos.
export type EnviaGeneratedShipment = {
  carrier: string;
  service: string;
  shipmentId: number | string;
  trackingNumber?: string | null;
  trackingNumbers?: string[] | null;
  trackUrl?: string | null;
  label?: string | null;
  // Uno por paquete enviado, en el mismo orden. Confirmado contra el sandbox
  // (DHL, Paquetexpress, UPS con 3 cajas): todos traen el MISMO
  // trackingNumber de la guía; el label es un solo PDF con una página por
  // caja y totalPrice ya es el total combinado.
  packages?: Array<{ trackingNumber?: string | null; weight?: number }> | null;
  totalPrice: number;
  currency?: string;
};

// Subconjunto de GET queries.*/guide/{trackingNumber} que consumimos.
// Confirmado contra el sandbox: responde { data: [ { tracking_number,
// status, status_id, shipped_at, delivered_at, ... } ] }. Únicos valores
// observados en el sandbox: "Created"/1 (guía recién comprada) y
// "Canceled"/4; el sandbox nunca avanza una guía a recolectada.
export type EnviaGuideStatus = {
  trackingNumber: string;
  status: string | null;
  statusId: number | null;
  shippedAt: string | null;
  deliveredAt: string | null;
};

// Body de POST /ship/pickup/, confirmado contra el sandbox campo por campo
// (el validador de Envia responde "Required property missing: X at
// #->properties:shipment->properties:pickup"): todo va anidado en
// shipment.pickup; timeFrom/timeTo son números (horas), no "HH:mm".
// trackingNumbers sí se valida ("Specified shipments not found" si alguna no
// existe) y acepta varias guías de la misma paquetería/origen en una sola
// solicitud.
export type EnviaPickupPayload = {
  origin: EnviaAddress;
  shipment: {
    type: number;
    carrier: string;
    pickup: {
      date: string;
      timeFrom: number;
      timeTo: number;
      totalPackages: number;
      totalWeight: number;
      trackingNumbers: string[];
      instructions?: string;
    };
  };
};

// data[0] de una respuesta exitosa: { id, carrier, origin, pickupNumber,
// pickupDate, pickupTimeFrom: "10", pickupTimeTo: "18", pickupFee }.
export type EnviaPickupConfirmation = {
  envioPickupId: string | null;
  pickupNumber: string | null;
  pickupDate: string | null;
  pickupFee: number | null;
};

export type EnviaCancelResult = {
  cancelled: boolean;
  raw: unknown;
};

export type EnviaClient = {
  quoteShipment: (payload: EnviaQuotePayload) => Promise<EnviaRate[]>;
  generateShipment: (payload: EnviaGeneratePayload) => Promise<EnviaGeneratedShipment>;
  downloadLabel: (labelUrl: string) => Promise<Buffer>;
  // Nombres de paquetería (carrier_name) activas para México, ya filtradas.
  // Cada una se usa como `shipment.carrier` en una cotización por separado,
  // porque /ship/rate/ exige un carrier explícito (no cotiza "todas a la vez").
  getAvailableCarriers: () => Promise<string[]>;
  cancelShipment: (carrier: string, trackingNumber: string) => Promise<EnviaCancelResult>;
};

function baseUrl(): string {
  const configured = process.env.ENVIA_API_BASE_URL;
  if (!configured || !configured.trim()) {
    throw new EnviaConfigurationError(
      "ENVIA_API_BASE_URL no configurado. Define la URL base de la API de Envia.com."
    );
  }
  return configured.trim().replace(/\/+$/, "");
}

// El estado de guías vive en otro host (queries.*). Si no se configura
// ENVIA_QUERIES_BASE_URL, se deriva del host de ENVIA_API_BASE_URL:
// api-test.envia.com -> queries.test.envia.com, api.envia.com -> queries.envia.com.
function queriesBaseUrl(): string {
  const configured = process.env.ENVIA_QUERIES_BASE_URL;
  if (configured && configured.trim()) return configured.trim().replace(/\/+$/, "");

  const host = new URL(baseUrl()).host;
  if (host === "api-test.envia.com") return "https://queries.test.envia.com";
  if (host === "api.envia.com") return "https://queries.envia.com";
  throw new EnviaConfigurationError(
    "ENVIA_QUERIES_BASE_URL no configurado y no se pudo derivar de ENVIA_API_BASE_URL."
  );
}

function apiToken(): string {
  const token = process.env.ENVIA_API_TOKEN;
  if (!token || !token.trim()) {
    throw new EnviaConfigurationError(
      "ENVIA_API_TOKEN no configurado. Define el token de la API de Envia.com."
    );
  }
  return token.trim();
}

// Envia devuelve errores en varias formas según el caso; se intenta extraer
// el mensaje más útil sin asumir una única estructura.
function extractEnviaErrorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== "object") return fallback;
  const candidate = body as Record<string, any>;

  if (typeof candidate.message === "string" && candidate.message.trim()) {
    return candidate.message;
  }
  if (candidate.error) {
    if (typeof candidate.error === "string" && candidate.error.trim()) return candidate.error;
    if (typeof candidate.error?.message === "string" && candidate.error.message.trim()) {
      return candidate.error.message;
    }
  }
  if (Array.isArray(candidate.errors) && candidate.errors.length > 0) {
    const messages = candidate.errors
      .map((entry: any) =>
        typeof entry === "string" ? entry : entry?.message ?? entry?.description ?? null
      )
      .filter((entry: unknown): entry is string => typeof entry === "string" && entry.trim().length > 0);
    if (messages.length > 0) return messages.join("; ");
  }
  if (Array.isArray(candidate.data) && candidate.data.length > 0) {
    const first = candidate.data[0];
    if (typeof first?.message === "string" && first.message.trim()) return first.message;
  }

  return fallback;
}

async function sendToEnvia<T>(
  path: string,
  options: { method: "GET" | "POST"; body?: unknown; base?: string }
): Promise<T> {
  const url = `${options.base ?? baseUrl()}${path}`;
  const token = apiToken();

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch (error) {
    throw new EnviaApiError(
      `No se pudo contactar a Envia.com: ${error instanceof Error ? error.message : "error de red"}`,
      502
    );
  }

  const raw = await response.text();
  let body: unknown = null;
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
  }

  if (!response.ok) {
    throw new EnviaApiError(
      extractEnviaErrorMessage(body, `Envia.com respondió ${response.status}`),
      response.status,
      body
    );
  }

  // Envia puede responder 200 con meta: "error" en algunos casos de negocio.
  const envelope = body as Record<string, any> | null;
  if (envelope && envelope.meta === "error") {
    throw new EnviaApiError(
      extractEnviaErrorMessage(body, "Envia.com rechazó la solicitud"),
      422,
      body
    );
  }

  return body as T;
}

async function postToEnvia<T>(path: string, payload: unknown): Promise<T> {
  return sendToEnvia<T>(path, { method: "POST", body: payload });
}

async function getFromEnvia<T>(path: string): Promise<T> {
  return sendToEnvia<T>(path, { method: "GET" });
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

// Regresa null si Envia no conoce esa guía (data vacío o sin coincidencia).
export async function getEnviaGuideStatus(trackingNumber: string): Promise<EnviaGuideStatus | null> {
  const body = await sendToEnvia<{ data?: Array<Record<string, any>> }>(
    `/guide/${encodeURIComponent(trackingNumber)}`,
    { method: "GET", base: queriesBaseUrl() }
  );
  const entries = Array.isArray(body?.data) ? body.data : [];
  const entry = entries.find((candidate) => candidate?.tracking_number === trackingNumber);
  if (!entry) return null;

  return {
    trackingNumber,
    status: nullableString(entry.status),
    statusId: typeof entry.status_id === "number" ? entry.status_id : null,
    shippedAt: nullableString(entry.shipped_at),
    deliveredAt: nullableString(entry.delivered_at),
  };
}

export async function quoteEnviaShipment(payload: EnviaQuotePayload): Promise<EnviaRate[]> {
  const body = await postToEnvia<{ meta?: string; data?: EnviaRate[] }>("/ship/rate/", payload);
  const rates = Array.isArray(body?.data) ? body.data : [];
  return rates.filter((rate) => rate && typeof rate.totalPrice === "number");
}

export async function generateEnviaShipment(
  payload: EnviaGeneratePayload
): Promise<EnviaGeneratedShipment> {
  const body = await postToEnvia<{ meta?: string; data?: EnviaGeneratedShipment[] }>(
    "/ship/generate/",
    payload
  );
  const generated = Array.isArray(body?.data) ? body.data[0] : null;
  if (!generated) {
    throw new EnviaApiError("Envia.com no devolvió datos de la guía generada", 502, body);
  }
  // Ningún carrier probado regresa más de una entrada aunque se manden
  // varios paquetes. Si alguno lo hiciera, esas guías ya están pagadas:
  // se deja registro para poder recuperarlas/cancelarlas a mano.
  if (body.data!.length > 1) {
    console.error("Envia /ship/generate/ devolvió más de una guía; solo se registra la primera", {
      trackingNumbers: body.data!.map((entry) => entry?.trackingNumber ?? null),
      shipmentIds: body.data!.map((entry) => entry?.shipmentId ?? null),
    });
  }
  return generated;
}

// Confirmado contra el sandbox real (POST /ship/cancel/ con
// { carrier, trackingNumber }): éxito responde 200 con meta:"cancel" y
// data:[{ carrier, service, trackingNumber, refundedAmount, ... }]. Los
// rechazos (guía ya cancelada, no encontrada, fuera de ventana de tiempo,
// etc.) vienen como 200 con meta:"error" — sendToEnvia ya los convierte en
// EnviaApiError con el mensaje real de Envia antes de llegar aquí, así que
// si esta función resuelve (no lanza) es porque Envia confirmó la cancelación.
// No se asume una única forma para "raw": se regresa el body completo tal
// cual, por si el shape cambia o varía por carrier.
export async function cancelEnviaShipment(
  carrier: string,
  trackingNumber: string
): Promise<EnviaCancelResult> {
  const body = await postToEnvia<Record<string, any>>("/ship/cancel/", { carrier, trackingNumber });
  return { cancelled: body?.meta === "cancel", raw: body };
}

// La respuesta de /available-carrier no está formalmente documentada para
// esta cuenta, así que el check de "activo" es deliberadamente laxo: acepta
// boolean/number/string en cualquiera de los nombres de campo razonables que
// Envia usa en distintos endpoints, en vez de apostarle a un único shape.
function isCarrierActive(entry: Record<string, any>): boolean {
  const candidates = [entry?.status, entry?.active, entry?.enabled, entry?.isActive];
  return candidates.some((value) => {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value === 1;
    if (typeof value === "string") return /^(active|activo|enabled|true|1)$/i.test(value.trim());
    return false;
  });
}

const AVAILABLE_CARRIERS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora
let availableCarriersCache: { carriers: string[]; expiresAt: number } | null = null;

// Expuesto solo para tests: limpia el cache en memoria entre pruebas.
export function resetAvailableCarriersCacheForTests(): void {
  availableCarriersCache = null;
}

export async function getAvailableEnviaCarriersMX(now = Date.now()): Promise<string[]> {
  if (availableCarriersCache && availableCarriersCache.expiresAt > now) {
    return availableCarriersCache.carriers;
  }

  const body = await getFromEnvia<{ meta?: string; data?: Array<Record<string, any>> }>(
    "/available-carrier/MX/0"
  );
  const list = Array.isArray(body?.data) ? body.data : [];

  const carriers = Array.from(
    new Set(
      list
        .filter((entry) => isCarrierActive(entry))
        .map((entry) =>
          typeof entry?.carrier_name === "string" && entry.carrier_name.trim()
            ? entry.carrier_name.trim()
            : null
        )
        .filter((name): name is string => name !== null)
    )
  );

  availableCarriersCache = { carriers, expiresAt: now + AVAILABLE_CARRIERS_CACHE_TTL_MS };
  return carriers;
}

// carrier-action/{x} NO acepta el nombre de la paquetería (400 "Invalid
// request params input"), solo su id numérico; con ?country_code=MX regresa
// todas las de México en una sola llamada: [{ id, name, country_code,
// action_id, action_name }]. "Soporta recolección" = tiene la acción
// "pickup" (no basta "pickup_mandatory", que tienen p. ej. almex/tresGuerras).
const PICKUP_CARRIERS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora, igual que available-carrier
let pickupCarriersCache: { carriers: string[]; expiresAt: number } | null = null;

// Expuesto solo para tests: limpia el cache en memoria entre pruebas.
export function resetPickupCarriersCacheForTests(): void {
  pickupCarriersCache = null;
}

export async function getEnviaPickupCarriersMX(now = Date.now()): Promise<string[]> {
  if (pickupCarriersCache && pickupCarriersCache.expiresAt > now) {
    return pickupCarriersCache.carriers;
  }

  const body = await sendToEnvia<{ data?: Array<Record<string, any>> }>(
    "/carrier-action?country_code=MX",
    { method: "GET", base: queriesBaseUrl() }
  );
  const list = Array.isArray(body?.data) ? body.data : [];

  const carriers = Array.from(
    new Set(
      list
        .filter((entry) => entry?.action_name === "pickup" && typeof entry?.name === "string")
        .map((entry) => String(entry.name).trim())
        .filter((name) => name.length > 0)
    )
  );

  pickupCarriersCache = { carriers, expiresAt: now + PICKUP_CARRIERS_CACHE_TTL_MS };
  return carriers;
}

export async function requestEnviaPickup(
  payload: EnviaPickupPayload
): Promise<EnviaPickupConfirmation> {
  const body = await postToEnvia<{ meta?: string; data?: Array<Record<string, any>> }>(
    "/ship/pickup/",
    payload
  );
  const entry = Array.isArray(body?.data) ? body.data[0] : null;
  if (!entry) {
    throw new EnviaApiError("Envia.com no devolvió datos de la recolección", 502, body);
  }

  return {
    envioPickupId: entry.id != null ? String(entry.id) : null,
    pickupNumber: nullableString(entry.pickupNumber),
    pickupDate: nullableString(entry.pickupDate),
    pickupFee: typeof entry.pickupFee === "number" ? entry.pickupFee : null,
  };
}

export async function downloadEnviaLabel(labelUrl: string): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(labelUrl);
  } catch (error) {
    throw new EnviaApiError(
      `No se pudo descargar el PDF de la guía: ${error instanceof Error ? error.message : "error de red"}`,
      502
    );
  }

  if (!response.ok) {
    throw new EnviaApiError(
      `No se pudo descargar el PDF de la guía (HTTP ${response.status})`,
      response.status
    );
  }

  return Buffer.from(await response.arrayBuffer());
}

export const enviaClient: EnviaClient = {
  quoteShipment: quoteEnviaShipment,
  generateShipment: generateEnviaShipment,
  downloadLabel: downloadEnviaLabel,
  getAvailableCarriers: getAvailableEnviaCarriersMX,
  cancelShipment: cancelEnviaShipment,
};
