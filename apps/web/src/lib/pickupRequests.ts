import type { PickupWindow } from "../api/pickupRequests";

// Mismos roles que comprar una guía (BUY_ROLES en shipping.service.ts).
const PICKUP_ROLES = ["ADMIN", "STAFF", "COUNTER", "MULTI_COUNTER"];

export function canRequestPickups(role: string | null | undefined): boolean {
  return !!role && PICKUP_ROLES.includes(role);
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

function hour(value: number): string {
  return `${String(value).padStart(2, "0")}:00`;
}

// "Hoy, martes 3 de noviembre, de 10:00 a 18:00". La fecha viene como
// YYYY-MM-DD de negocio; se arma a mano para no depender de la zona horaria
// del navegador.
// "jueves 26 de noviembre" a partir de YYYY-MM-DD de negocio.
export function formatPickupDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return `${WEEKDAYS[weekday]} ${day} de ${MONTHS[month - 1]}`;
}

export function formatPickupWindow(window: PickupWindow): string {
  const prefix = window.sameDay ? "Hoy, " : "";
  return `${prefix}${formatPickupDate(window.date)}, de ${hour(window.timeFrom)} a ${hour(window.timeTo)}`;
}

// Aviso cuando la paquetería rechazó la fecha de la vista previa y el
// servidor la movió; null si se usó la fecha original.
export function pickupDateShiftNotice(result: {
  dateShifted: boolean;
  requestedDate: string;
  rejectedDates: string[];
}): string | null {
  if (!result.dateShifted) return null;
  const rejected = (result.rejectedDates.length > 0 ? result.rejectedDates : [result.requestedDate]).map(
    formatPickupDate
  );
  const list = rejected.length === 1 ? rejected[0] : `${rejected.slice(0, -1).join(", ")} y ${rejected.at(-1)}`;
  return `Ojo: la fecha cambió respecto a la vista previa. La paquetería no recolecta el ${list}, así que se programó para el siguiente día hábil disponible.`;
}

export function formatKg(value: number): string {
  return `${value.toLocaleString("es-MX", { maximumFractionDigits: 2 })} kg`;
}

// Total de recolecciones en una pestaña del historial (para el contador).
export function countHistoryPickups(branches: Array<{ pickups: unknown[] }>): number {
  return branches.reduce((sum, branch) => sum + branch.pickups.length, 0);
}

export function formatPickupCost(value: number): string {
  return value.toLocaleString("es-MX", { style: "currency", currency: "MXN" });
}
