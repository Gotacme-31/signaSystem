import { apiFetch } from "./http";

export type ShipmentStatus = "PURCHASED" | "CANCELLED";

export type ShippingDimensionsInput = {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

// Una caja de la guía. Envia emite UNA guía por compra (un número de rastreo
// y un PDF con una página por caja), así que trackingNumber hoy coincide con
// el de la guía.
export type ShipmentPackage = {
  packageIndex: number;
  weightKg: number | string;
  lengthCm: number | string;
  widthCm: number | string;
  heightCm: number | string;
  trackingNumber: string | null;
};

export const MAX_SHIPMENT_PACKAGES = 5;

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

export type OrderShipment = {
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
  packages: ShipmentPackage[];
  purchasedAt: string;
};

export type OrderShipmentSummary = {
  id: number;
  carrier: string;
  service: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  cost: number | string;
  status: ShipmentStatus;
  orderFileId: number | null;
  packageCount?: number;
  packages?: ShipmentPackage[];
  purchasedAt: string;
};

export async function getOrderShipping(
  orderId: number
): Promise<{ orderId: number; shippingCost: string; shipment: OrderShipment | null }> {
  return apiFetch(`/orders/${orderId}/shipping`);
}

export async function quoteOrderShipping(
  orderId: number,
  packages: ShippingDimensionsInput[]
): Promise<{ orderId: number; rates: QuotedRate[] }> {
  return apiFetch(`/orders/${orderId}/shipping/quote`, {
    method: "POST",
    body: JSON.stringify({ packages }),
  });
}

export type ShippingDraftDestinationInput = {
  recipientName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber?: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
  references?: string | null;
};

export async function quoteDraftShipping(
  branchId: number,
  destination: ShippingDraftDestinationInput,
  dimensions: ShippingDimensionsInput
): Promise<{ rates: QuotedRate[] }> {
  return apiFetch(`/shipping/quote-draft`, {
    method: "POST",
    body: JSON.stringify({ branchId, destination, ...dimensions }),
  });
}

export async function buyOrderShipping(
  orderId: number,
  input: { packages: ShippingDimensionsInput[]; carrier: string; service: string }
): Promise<{ shipment: OrderShipment; shippingCost: string; total: string }> {
  return apiFetch(`/orders/${orderId}/shipping/buy`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}
