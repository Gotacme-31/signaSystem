import { apiFetch } from "./http";

export type PickupSupport = "SUPPORTED" | "UNSUPPORTED" | "UNKNOWN";

// Calculada por el servidor (America/Mexico_City): el cliente nunca manda
// fecha ni horario.
export type PickupWindow = {
  date: string; // YYYY-MM-DD
  timeFrom: number;
  timeTo: number;
  sameDay: boolean;
};

export type PickupGroupShipment = {
  shipmentId: number;
  orderId: number;
  trackingNumber: string;
  packageCount: number;
  weightKg: number;
};

export type PickupGroup = {
  branchId: number;
  carrier: string;
  pickupSupport: PickupSupport;
  totalPackages: number;
  totalWeightKg: number;
  shipments: PickupGroupShipment[];
};

export type PickupBranch = {
  branchId: number;
  branchName: string;
  groups: PickupGroup[];
};

export type PickupGroupsResponse = {
  window: PickupWindow;
  branches: PickupBranch[];
};

export type PickupRequestResult = {
  pickupRequestId: number;
  branchId: number;
  carrier: string;
  // Ventana que Envia ACEPTÓ (puede ser posterior a la de la vista previa).
  window: PickupWindow;
  // Fecha calculada originalmente; si la paquetería rechazó ese día, el
  // servidor avanzó al siguiente día hábil (dateShifted = true).
  requestedDate: string;
  dateShifted: boolean;
  rejectedDates: string[];
  pickupNumber: string | null;
  cost: number | null;
  totalPackages: number;
  totalWeightKg: number;
  shipmentIds: number[];
};

export async function getPickupGroups(): Promise<PickupGroupsResponse> {
  return apiFetch("/shipping/pickups");
}

// Solo { branchId, carrier }: las guías incluidas, los totales y la fecha se
// recalculan en el servidor al momento de enviar.
export async function requestPickup(branchId: number, carrier: string): Promise<PickupRequestResult> {
  return apiFetch("/shipping/pickups", {
    method: "POST",
    body: JSON.stringify({ branchId, carrier }),
  });
}

// ---------- Historial (GET /shipping/pickups/history) ----------

export type PickupHistoryStatus = "SCHEDULED" | "PAST";

export type PickupHistoryShipment = {
  shipmentId: number;
  orderId: number;
  trackingNumber: string | null;
  packageCount: number;
  weightKg: number;
};

export type PickupHistoryEntry = {
  pickupRequestId: number;
  branchId: number;
  branchName: string;
  carrier: string;
  status: PickupHistoryStatus;
  // Fecha y horario guardados en PickupRequest (la fecha que Envia aceptó).
  window: PickupWindow;
  pickupNumber: string | null;
  cost: number | null;
  totalPackages: number;
  totalWeightKg: number;
  requestedAt: string; // ISO
  shipments: PickupHistoryShipment[];
};

// Mismo agrupado por sucursal que PickupBranch ("Por pedir").
export type PickupHistoryBranch = {
  branchId: number;
  branchName: string;
  pickups: PickupHistoryEntry[];
};

export type PickupHistoryResponse = {
  today: string; // YYYY-MM-DD de negocio
  scheduled: PickupHistoryBranch[]; // la más próxima primero
  past: PickupHistoryBranch[]; // la más reciente primero
};

export async function getPickupHistory(): Promise<PickupHistoryResponse> {
  return apiFetch("/shipping/pickups/history");
}
