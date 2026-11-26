import type { Response } from "express";
import type { AuthedRequest } from "../middlewares/auth";
import {
  buyShipmentForOrder,
  getActiveShipmentForOrder,
  quoteShipmentForAddresses,
  quoteShipmentForOrder,
  ShippingError,
} from "../services/shipping.service";
import { EnviaApiError, EnviaConfigurationError } from "../lib/envia-client";
import { listPickupGroups, listPickupHistory, requestPickupForGroup } from "../services/pickup-request.service";

function parseId(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function handleShippingError(res: Response, error: unknown, fallback: string) {
  if (error instanceof ShippingError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  if (error instanceof EnviaConfigurationError) {
    return res.status(500).json({ error: error.message, code: "ENVIA_NOT_CONFIGURED" });
  }
  if (error instanceof EnviaApiError) {
    // Los errores de negocio de Envia se devuelven como 502 para distinguirlos
    // de errores de validación propios, conservando el mensaje del proveedor.
    const status = error.status >= 400 && error.status < 500 ? 422 : 502;
    return res.status(status).json({ error: error.message, code: "ENVIA_API_ERROR" });
  }

  console.error(fallback, error);
  return res.status(500).json({ error: fallback });
}

function dimensionsFromBody(body: any) {
  return {
    weightKg: Number(body?.weightKg),
    lengthCm: Number(body?.lengthCm),
    widthCm: Number(body?.widthCm),
    heightCm: Number(body?.heightCm),
  };
}

// Body nuevo: { packages: [{ weightKg, lengthCm, widthCm, heightCm }, ...] }.
// Un body con las medidas sueltas (formato anterior) se toma como un paquete.
function packagesFromBody(body: any) {
  return Array.isArray(body?.packages)
    ? body.packages.map(dimensionsFromBody)
    : [dimensionsFromBody(body)];
}

// POST /orders/:orderId/shipping/quote
export async function quoteOrderShipping(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ error: "orderId inválido" });

    const result = await quoteShipmentForOrder(orderId, packagesFromBody(req.body), authUser);
    return res.json(result);
  } catch (error) {
    return handleShippingError(res, error, "Error cotizando el envío");
  }
}

// POST /orders/:orderId/shipping/buy
export async function buyOrderShipping(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ error: "orderId inválido" });

    const result = await buyShipmentForOrder(
      orderId,
      {
        packages: packagesFromBody(req.body),
        carrier: String(req.body?.carrier ?? ""),
        service: String(req.body?.service ?? ""),
      },
      authUser
    );

    return res.status(201).json(result);
  } catch (error) {
    return handleShippingError(res, error, "Error comprando la guía de envío");
  }
}

// POST /shipping/quote-draft
export async function quoteDraftShipping(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    const branchId = parseId(req.body?.branchId);
    if (!branchId) return res.status(400).json({ error: "branchId inválido" });

    const result = await quoteShipmentForAddresses(
      {
        ...dimensionsFromBody(req.body),
        branchId,
        destination: {
          recipientName: String(req.body?.destination?.recipientName ?? ""),
          phone: String(req.body?.destination?.phone ?? ""),
          street: String(req.body?.destination?.street ?? ""),
          exteriorNumber: String(req.body?.destination?.exteriorNumber ?? ""),
          interiorNumber: req.body?.destination?.interiorNumber
            ? String(req.body.destination.interiorNumber)
            : null,
          neighborhood: String(req.body?.destination?.neighborhood ?? ""),
          city: String(req.body?.destination?.city ?? ""),
          state: String(req.body?.destination?.state ?? ""),
          zipCode: String(req.body?.destination?.zipCode ?? ""),
          references: req.body?.destination?.references
            ? String(req.body.destination.references)
            : null,
        },
      },
      authUser
    );
    return res.json(result);
  } catch (error) {
    return handleShippingError(res, error, "Error cotizando el envío");
  }
}

// GET /orders/:orderId/shipping
export async function getOrderShipping(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ error: "orderId inválido" });

    const result = await getActiveShipmentForOrder(orderId, authUser);
    return res.json(result);
  } catch (error) {
    return handleShippingError(res, error, "Error consultando el envío del pedido");
  }
}

// GET /shipping/pickups — guías listas para recolección, agrupadas por
// sucursal + paquetería, con la ventana calculada por el servidor.
export async function getPickupGroups(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    return res.json(await listPickupGroups(authUser));
  } catch (error) {
    return handleShippingError(res, error, "Error consultando las guías para recolección");
  }
}

// GET /shipping/pickups/history — recolecciones ya solicitadas, separadas en
// programadas (hoy o después) y pasadas, con las guías que cubre cada una.
export async function getPickupHistory(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    return res.json(await listPickupHistory(authUser));
  } catch (error) {
    return handleShippingError(res, error, "Error consultando el historial de recolecciones");
  }
}

// POST /shipping/pickups — body { branchId, carrier } y nada más: las guías,
// los totales y la fecha/horario se calculan en el servidor al momento.
export async function postPickupRequest(req: AuthedRequest, res: Response) {
  try {
    const authUser = req.auth;
    if (!authUser) return res.status(401).json({ error: "No autorizado" });

    const result = await requestPickupForGroup(authUser, {
      branchId: Number(req.body?.branchId),
      carrier: String(req.body?.carrier ?? ""),
    });
    return res.status(201).json(result);
  } catch (error) {
    return handleShippingError(res, error, "Error solicitando la recolección");
  }
}
