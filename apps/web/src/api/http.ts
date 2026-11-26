const API_BASE = (import.meta.env.VITE_API_URL ?? "http://localhost:3001").replace(/\/$/, "");

import { getToken } from "../auth/storage";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function headersToObject(h?: HeadersInit): Record<string, string> {
  if (!h) return {};
  if (h instanceof Headers) return Object.fromEntries(h.entries());
  if (Array.isArray(h)) return Object.fromEntries(h);
  return h as Record<string, string>;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const extra = headersToObject(options.headers);

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra,
    },
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    let details: unknown;
    try {
      const data = await res.json();
      msg = data?.error ?? data?.message ?? msg;
      code = data?.code;
      details = data;
    } catch {
      // Keep the HTTP fallback when the response body is not JSON.
    }
    throw new ApiError(msg, res.status, code, details);
  }

  return res.json() as Promise<T>;
}

export const GENERIC_ERROR_MESSAGE = "Ocurrió un error. Intenta de nuevo o contacta a soporte.";

// Errores de negocio (status 4xx con mensaje en español pensado para mostrarse) conservan su
// mensaje. Los errores sin code reconocido que vienen de un 500 genérico, o con
// code === "INTERNAL_ERROR", se reemplazan por un mensaje amigable para no exponer detalles
// técnicos del servidor (Prisma, stack traces, rutas de archivos, etc.).
export function friendlyErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status >= 500 || error.code === "INTERNAL_ERROR") {
      return GENERIC_ERROR_MESSAGE;
    }
    return error.message || fallback;
  }
  return fallback;
}

// A diferencia de friendlyErrorMessage, nunca sustituye el mensaje por el
// genérico: lo usan flujos (compra/cotización de envío) donde el backend ya
// cura mensajes seguros para 5xx (Envia caído, Envia rechazó la solicitud,
// ENVIA_API_TOKEN no configurado) y ocultarlos deja al staff sin el motivo
// real para reintentar o escalar.
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message || fallback;
  return error instanceof Error ? error.message : fallback;
}
