import assert from "node:assert/strict";
import test from "node:test";
import {
  ShippingAddressError,
  validateBranchShippingOriginInput,
  validateOrderShippingAddressInput,
} from "./shipping-address.service";

const VALID_ORDER_ADDRESS = {
  recipientName: "Ana López",
  phone: "5512345678",
  street: "Av. Reforma",
  exteriorNumber: "123",
  interiorNumber: "4B",
  neighborhood: "Centro",
  city: "CDMX",
  state: "CDMX",
  zipCode: "06000",
  references: "Portón negro",
};

const REQUIRED_ORDER_FIELDS = [
  "recipientName",
  "phone",
  "street",
  "exteriorNumber",
  "neighborhood",
  "city",
  "state",
  "zipCode",
] as const;

test("validateOrderShippingAddressInput accepts a complete address and trims values", () => {
  const result = validateOrderShippingAddressInput({
    ...VALID_ORDER_ADDRESS,
    recipientName: "  Ana López  ",
  });

  assert.deepEqual(result, {
    recipientName: "Ana López",
    phone: "5512345678",
    street: "Av. Reforma",
    exteriorNumber: "123",
    interiorNumber: "4B",
    neighborhood: "Centro",
    city: "CDMX",
    state: "CDMX",
    zipCode: "06000",
    references: "Portón negro",
  });
});

test("validateOrderShippingAddressInput treats omitted optional fields as null", () => {
  const { interiorNumber, references, ...withoutOptional } = VALID_ORDER_ADDRESS;
  const result = validateOrderShippingAddressInput(withoutOptional);

  assert.equal(result.interiorNumber, null);
  assert.equal(result.references, null);
});

test("validateOrderShippingAddressInput rejects a missing shippingAddress block entirely", () => {
  assert.throws(
    () => validateOrderShippingAddressInput(undefined),
    (error: unknown) => error instanceof ShippingAddressError
  );
});

for (const field of REQUIRED_ORDER_FIELDS) {
  test(`validateOrderShippingAddressInput rejects when "${field}" is missing`, () => {
    const { [field]: _omitted, ...incomplete } = VALID_ORDER_ADDRESS;
    assert.throws(
      () => validateOrderShippingAddressInput(incomplete),
      (error: unknown) => error instanceof ShippingAddressError
    );
  });

  test(`validateOrderShippingAddressInput rejects when "${field}" is blank`, () => {
    assert.throws(
      () => validateOrderShippingAddressInput({ ...VALID_ORDER_ADDRESS, [field]: "   " }),
      (error: unknown) => error instanceof ShippingAddressError
    );
  });
}

const VALID_BRANCH_ORIGIN = {
  contactName: "Sucursal Centro",
  phone: "5512345678",
  street: "Av. Reforma",
  exteriorNumber: "10",
  interiorNumber: null,
  neighborhood: "Centro",
  city: "CDMX",
  state: "CDMX",
  zipCode: "06000",
};

const REQUIRED_BRANCH_FIELDS = [
  "contactName",
  "phone",
  "street",
  "exteriorNumber",
  "neighborhood",
  "city",
  "state",
  "zipCode",
] as const;

test("validateBranchShippingOriginInput accepts a complete origin and trims values, without a references field", () => {
  const result = validateBranchShippingOriginInput(VALID_BRANCH_ORIGIN);

  assert.deepEqual(result, {
    contactName: "Sucursal Centro",
    phone: "5512345678",
    street: "Av. Reforma",
    exteriorNumber: "10",
    interiorNumber: null,
    neighborhood: "Centro",
    city: "CDMX",
    state: "CDMX",
    zipCode: "06000",
  });
  assert.equal(Object.prototype.hasOwnProperty.call(result, "references"), false);
});

for (const field of REQUIRED_BRANCH_FIELDS) {
  test(`validateBranchShippingOriginInput rejects when "${field}" is missing`, () => {
    const { [field]: _omitted, ...incomplete } = VALID_BRANCH_ORIGIN;
    assert.throws(
      () => validateBranchShippingOriginInput(incomplete),
      (error: unknown) => error instanceof ShippingAddressError
    );
  });
}
