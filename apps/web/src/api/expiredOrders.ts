import { apiFetch } from "./http";

export type ExpiredOrder = {
  id: number;
  stage: "REGISTERED" | "IN_PROGRESS" | "READY" | "DELIVERED" | "EXPIRED";
  shippingType: "PICKUP" | "DELIVERY";
  paymentMethod: "CASH" | "TRANSFER" | "CARD";
  deliveryDate: string;
  deliveryTime?: string | null;
  readyAt?: string | null;
  deliveredAt?: string | null;
  createdAt: string;
  total: string | number;
  notes?: string | null;

  customer: {
    id: number;
    name: string;
    phone: string;
  };

  branch: {
    id: number;
    name: string;
  };

  pickupBranch?: {
    id: number;
    name: string;
  } | null;

  items: Array<{
    id: number;
    quantity: string | number;
    subtotal: string | number;
    isCustomProduct?: boolean;
    customProductName?: string;
    customUnitType?: "METER" | "PIECE";
    customUnitPrice?: number | string;
    productNameSnapshot?: string;
    unitTypeSnapshot?: "METER" | "PIECE";
    product?: {
      id: number;
      name: string;
      unitType: "METER" | "PIECE";
    } | null;
  }>;
};

export async function getExpiredOrders(params?: { q?: string }) {
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set("q", params.q.trim());

  const query = qs.toString();

  return apiFetch<{ orders: ExpiredOrder[] }>(
    `/orders/expired${query ? `?${query}` : ""}`
  );
}

export async function deleteExpiredOrderPermanent(id: number) {
  return apiFetch<{ success: boolean; message: string; shipmentCancellationWarning?: string }>(
    `/orders/${id}/permanent`,
    { method: "DELETE" }
  );
}