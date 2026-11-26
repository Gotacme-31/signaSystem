export class ShippingAddressError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "ShippingAddressError";
  }
}

function requireTrimmedString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ShippingAddressError(`El campo "${label}" es requerido`);
  }
  return value.trim();
}

function optionalTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export type OrderShippingAddressData = {
  recipientName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
  references: string | null;
};

export function validateOrderShippingAddressInput(raw: unknown): OrderShippingAddressData {
  const body = (raw ?? {}) as Record<string, unknown>;

  return {
    recipientName: requireTrimmedString(body.recipientName, "nombre de quien recibe"),
    phone: requireTrimmedString(body.phone, "teléfono"),
    street: requireTrimmedString(body.street, "calle"),
    exteriorNumber: requireTrimmedString(body.exteriorNumber, "número exterior"),
    interiorNumber: optionalTrimmedString(body.interiorNumber),
    neighborhood: requireTrimmedString(body.neighborhood, "colonia"),
    city: requireTrimmedString(body.city, "ciudad"),
    state: requireTrimmedString(body.state, "estado"),
    zipCode: requireTrimmedString(body.zipCode, "código postal"),
    references: optionalTrimmedString(body.references),
  };
}

export type BranchShippingOriginData = {
  contactName: string;
  phone: string;
  street: string;
  exteriorNumber: string;
  interiorNumber: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
};

export function validateBranchShippingOriginInput(raw: unknown): BranchShippingOriginData {
  const body = (raw ?? {}) as Record<string, unknown>;

  return {
    contactName: requireTrimmedString(body.contactName, "nombre de contacto"),
    phone: requireTrimmedString(body.phone, "teléfono"),
    street: requireTrimmedString(body.street, "calle"),
    exteriorNumber: requireTrimmedString(body.exteriorNumber, "número exterior"),
    interiorNumber: optionalTrimmedString(body.interiorNumber),
    neighborhood: requireTrimmedString(body.neighborhood, "colonia"),
    city: requireTrimmedString(body.city, "ciudad"),
    state: requireTrimmedString(body.state, "estado"),
    zipCode: requireTrimmedString(body.zipCode, "código postal"),
  };
}
