// src/api/orders.ts

import { apiFetch } from "./http";

export type ParamChargeType = "PER_METER" | "PER_PIECE";

export type SelectedParamRequest = {
  paramId: number;
  pieceQty?: number;
};

export type OrderPaymentRequest = {
  method: "CASH" | "TRANSFER" | "CARD";
  amount: number | string;
  reference?: string | null;
};

export type OrderShippingAddressInput = {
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

export type OrderShippingAddress = OrderShippingAddressInput & {
  id: number;
  country?: string;
};

export type OrderPayment = {
  id: number;
  method: "CASH" | "TRANSFER" | "CARD";
  amount: number;
  reference?: string | null;
  createdAt: string;
};

// ========== TIPOS PARA CREAR ÓRDENES ==========
export type OrderItemRequest = {
  productId: number;
  quantity: string;
  variantId?: number | null;
  paramIds?: number[];
  selectedParams?: SelectedParamRequest[];
  isCustomProduct?: boolean;
  customProductName?: string;
  customUnitType?: "METER" | "PIECE";
  customUnitPrice?: number | string;
};

export type OrderRequest = {
  clientRequestId?: string;
  customerId: number;
  branchId: number;
  pickupBranchId: number;
  shippingType: "PICKUP" | "DELIVERY";
  shippingAddress?: OrderShippingAddressInput;
  paymentMethod?: "CASH" | "TRANSFER" | "CARD";
  payments: OrderPaymentRequest[];
  deliveryDate: string;
  deliveryTime?: string | null;
  deliveryScheduleSource?: "AUTO" | "MANUAL";
  notes?: string | null;
  hasIva?: boolean;
  items: OrderItemRequest[];
};

export type OrderResponse = {
  orderId: number;
  subtotalBeforeTax?: number | string;
  hasIva?: boolean;
  ivaAmount?: number | string;
  total: number | string;
  branchId?: number;
  pickupBranchId?: number;
  estimatedReadyAt?: string | null;
  deliveryScheduleSource?: "AUTO" | "MANUAL";
  message?: string;
  idempotent?: boolean;
};

export async function createOrder(order: OrderRequest): Promise<OrderResponse> {
  return apiFetch("/orders", {
    method: "POST",
    body: JSON.stringify(order),
  });
}

// ========== TIPOS PARA EDITAR ÓRDENES ==========
export type OrderStage = "REGISTERED" | "IN_PROGRESS" | "READY" | "DELIVERED" | "EXPIRED";
export type ShippingType = "PICKUP" | "DELIVERY";
export type PaymentMethod = "CASH" | "TRANSFER" | "CARD";
export type UnitType = "METER" | "PIECE";
export type ShippingStage = "SHIPPED" | "RECEIVED";
export type ProductionScheduleStatus = "NOT_REQUIRED" | "AUTO_SCHEDULED" | "AUTO_OVERFLOW_ESTIMATED" | "MANUAL_REQUIRED" | "MANUAL_SET" | "FAILED";
export type ProductionScheduleSource = "NONE" | "AUTO" | "MANUAL";

export type OrderProduct = {
  id: number;
  name: string;
  unitType: UnitType;
  needsVariant: boolean;
  minQty?: string | number;
  qtyStep?: string | number;
};

export type ProductVariant = {
  id: number;
  name: string;
  order: number;
  isActive: boolean;
};

export type OrderItemOption = {
  id: number;
  name: string;
  priceDelta: string | number;
  optionId?: number;
  chargeType?: ParamChargeType;
  quantity?: number | string;
  appliedTimeMinutesPerUnit?: number;
  appliedExtraTimeMinutes?: number;
};

export type OrderItemStep = {
  id: number;
  name: string;
  order: number;
  status: "PENDING" | "DONE";
  doneAt?: string | null;
};

export type OrderItem = {
  id: number;
  orderId: number;
  productId: number;
  product: OrderProduct;
  productNameSnapshot: string;
  unitTypeSnapshot: UnitType;
  quantity: number;
  variantId?: number | null;
  variantRef?: ProductVariant | null;
  variant?: any;
  appliedMinQty?: number | null;
  appliedPricingGroupId?: number | null;
  appliedGroupQuantity?: number | null;
  unitPrice: number;
  subtotal: number;
  productionStep: string;
  currentStepOrder: number;
  isReady: boolean;
  steps: OrderItemStep[];
  options: OrderItemOption[];
  createdAt: string;
  updatedAt: string;
  isCustomProduct?: boolean;
  customProductName?: string;
  customUnitType?: UnitType;
  customUnitPrice?: number;
  autoEstimatedReadyAt?: string | null;
  manualReadyAt?: string | null;
  estimatedReadyAt?: string | null;
  baseProductionReadyAt?: string | null;
  productionScheduleStatus?: ProductionScheduleStatus;
  productionScheduleSource?: ProductionScheduleSource;
  productionScheduleMessage?: string | null;
};

export type BranchBasic = {
  id: number;
  name: string;
  isActive?: boolean;
};

export type OrderCustomer = {
  id: number;
  name: string;
  phone: string;
  createdAt?: string;
};

export type OrderCreator = {
  id: number;
  name: string;
  username: string;
  role: "ADMIN" | "STAFF" | "COUNTER" | "MULTI_COUNTER" | "PRODUCTION";
};

export type OrderDetails = {
  id: number;
  branchId: number;
  branch: BranchBasic;
  customerId: number;
  customer: OrderCustomer;
  pickupBranchId: number;
  pickupBranch: BranchBasic;
  createdBy: number;
  creator?: OrderCreator;
  stage: OrderStage;
  shippingType: ShippingType;
  shippingAddress?: OrderShippingAddress | null;
  paymentMethod: PaymentMethod;
  payments?: OrderPayment[];
  shippingStage?: ShippingStage | null;
  deliveryDate: string;
  deliveryTime?: string | null;
  autoEstimatedReadyAt?: string | null;
  manualReadyAt?: string | null;
  estimatedReadyAt?: string | null;
  productionScheduleStatus?: ProductionScheduleStatus;
  productionScheduleSource?: ProductionScheduleSource;
  productionScheduleMessage?: string | null;
  notes?: string | null;
  subtotalBeforeTax?: number;
  hasIva?: boolean;
  ivaAmount?: number;
  shippingCost?: number | string;
  shipments?: Array<{
    id: number;
    carrier: string;
    service: string;
    trackingNumber: string | null;
    trackingUrl: string | null;
    cost: number | string;
    status: "PURCHASED" | "CANCELLED";
    orderFileId: number | null;
    purchasedAt: string;
  }>;
  total: number;
  deliveredAt?: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  inventoryReturnedAt?: string | null;
  items: OrderItem[];
};

export type OrdersResponse = {
  orders: OrderDetails[];
  pagination?: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
};

export type UpdateOrderItemData = {
  id: number;
  quantity?: number | string;
  isReady?: boolean;
  currentStepOrder?: number;
  variantId?: number | null;
  options?: Array<{
    id?: number;
    optionId: number;
    name: string;
    priceDelta: number;
  }>;
  selectedParams?: SelectedParamRequest[];
  manualReadyAt?: string | null;
  isCustomProduct?: boolean;
  customProductName?: string;
  customUnitType?: "METER" | "PIECE";
  customUnitPrice?: number | string;
};

export type UpdateOrderData = {
  version: number;
  deliveryDate?: string;
  deliveryTime?: string | null;
  manualReadyAt?: string | null;
  notes?: string | null;
  paymentMethod?: PaymentMethod;
  payments?: OrderPaymentRequest[];
  shippingType?: ShippingType;
  shippingAddress?: OrderShippingAddressInput;
  hasIva?: boolean;
  stage?: OrderStage;
  shippingStage?: ShippingStage | null;
  deliveredAt?: string | null;
  items?: UpdateOrderItemData[];
};

export async function getOrderById(id: number): Promise<{ order: OrderDetails }> {
  return apiFetch(`/orders/${id}`);
}

export async function getActiveOrders(params?: {
  scope?: "all" | "branch";
  branchId?: number;
  stage?: OrderStage;
  fromDate?: string;
  toDate?: string;
  search?: string;
}): Promise<OrdersResponse> {
  const queryParams = new URLSearchParams();
  if (params?.scope) queryParams.append("scope", params.scope);
  if (params?.branchId) queryParams.append("branchId", params.branchId.toString());
  if (params?.stage) queryParams.append("stage", params.stage);
  if (params?.fromDate) queryParams.append("fromDate", params.fromDate);
  if (params?.toDate) queryParams.append("toDate", params.toDate);
  if (params?.search) queryParams.append("search", params.search);

  return apiFetch(`/orders/active?${queryParams.toString()}`);
}

export async function nextOrderItemStep(itemId: number): Promise<{ success: boolean }> {
  return apiFetch(`/order-items/${itemId}/next-step`, {
    method: "POST",
  });
}

export async function deliverOrder(orderId: number): Promise<{ success: boolean }> {
  return apiFetch(`/orders/${orderId}/deliver`, {
    method: "POST",
  });
}

export async function updateOrder(id: number, data: UpdateOrderData): Promise<{ success: boolean; total?: string }> {
  return apiFetch(`/orders/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function getOrderItemManualReadyTimes(itemId: number, date: string): Promise<{ times: string[] }> {
  const q = new URLSearchParams({ date });
  return apiFetch(`/orders/order-items/${itemId}/manual-ready-times?${q.toString()}`);
}

export type OrderCancellationResult = {
  order: unknown;
  idempotent?: boolean;
  shipmentCancellationWarning?: string;
};

export async function cancelOrder(id: number): Promise<OrderCancellationResult> {
  return apiFetch(`/orders/${id}`, {
    method: "DELETE",
  });
}

export type DeleteOrderResult = {
  success: boolean;
  message: string;
  shipmentCancellationWarning?: string;
};

export async function deleteOrder(id: number): Promise<DeleteOrderResult> {
  return apiFetch(`/orders/${id}/permanent`, {
    method: "DELETE",
  });
}
