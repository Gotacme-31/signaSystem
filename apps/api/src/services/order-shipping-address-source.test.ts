import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.cwd(), "../..");
const controller = readFileSync(resolve(root, "apps/api/src/controllers/order.controller.ts"), "utf8");
const schema = readFileSync(resolve(root, "packages/db/prisma/schema.prisma"), "utf8");
const migration = readFileSync(
  resolve(root, "packages/db/prisma/migrations/20260929120000_add_shipping_addresses/migration.sql"),
  "utf8"
);
const adminRoutes = readFileSync(resolve(root, "apps/api/src/routes/admin.routes.ts"), "utf8");

const createStart = controller.indexOf("export async function createOrder");
const createEnd = controller.indexOf("export async function verifyBranchPassword", createStart);
const createOrderFn = controller.slice(createStart, createEnd);

const updateStart = controller.indexOf("export async function updateOrder");
const updateEnd = controller.indexOf("export async function cancelOrder", updateStart);
const updateOrderFn = controller.slice(updateStart, updateEnd);

test("schema and migration for shipping addresses are additive with 1:1 cascading relations", () => {
  assert.match(schema, /model OrderShippingAddress \{[\s\S]*?orderId\s+Int\s+@unique/);
  assert.match(schema, /order Order @relation\(fields: \[orderId\], references: \[id\], onDelete: Cascade\)/);
  assert.match(schema, /model BranchShippingOrigin \{[\s\S]*?branchId\s+Int\s+@unique/);
  assert.match(schema, /branch Branch @relation\(fields: \[branchId\], references: \[id\], onDelete: Cascade\)/);
  assert.match(schema, /shippingAddress\s+OrderShippingAddress\?/);
  assert.match(schema, /shippingOrigin\s+BranchShippingOrigin\?/);

  assert.match(migration, /CREATE TABLE "OrderShippingAddress"/);
  assert.match(migration, /CREATE TABLE "BranchShippingOrigin"/);
  assert.match(migration, /CREATE UNIQUE INDEX "OrderShippingAddress_orderId_key"/);
  assert.match(migration, /CREATE UNIQUE INDEX "BranchShippingOrigin_branchId_key"/);
  assert.match(migration, /ON DELETE CASCADE ON UPDATE CASCADE/);
  assert.doesNotMatch(migration, /^\s*(UPDATE|DELETE FROM|DROP|TRUNCATE|INSERT)\b/im);

  // La Fase 2 agregó Shipment a propósito; lo que sigue fuera de alcance es la
  // cancelación de guías y el tracking automático por webhooks.
  assert.doesNotMatch(schema, /model ShipmentWebhook|model ShipmentTrackingEvent/);
});

test("createOrder requires a shippingAddress block only when shippingType is DELIVERY, and rejects it structurally before starting the transaction", () => {
  const validationIndex = createOrderFn.indexOf('body.shippingType === "DELIVERY"');
  const transactionIndex = createOrderFn.indexOf("prisma.$transaction");
  assert.notEqual(validationIndex, -1);
  assert.ok(validationIndex < transactionIndex, "la validación de dirección debe correr antes de abrir la transacción");
  assert.match(createOrderFn, /validateOrderShippingAddressInput\(body\.shippingAddress\)/);
  assert.match(createOrderFn, /validationError instanceof ShippingAddressError/);
});

test("createOrder creates the OrderShippingAddress inside the same transaction as the Order, only when provided", () => {
  const orderCreateIndex = createOrderFn.indexOf("const order = await tx.order.create");
  const shippingAddressCreateIndex = createOrderFn.indexOf("tx.orderShippingAddress.create");
  assert.notEqual(shippingAddressCreateIndex, -1);
  assert.ok(orderCreateIndex < shippingAddressCreateIndex, "el Order debe crearse antes que su OrderShippingAddress");
  assert.match(createOrderFn, /if \(shippingAddressData\) \{\s*await tx\.orderShippingAddress\.create/);
});

test("updateOrder requires an address only when there isn't one yet, and never deletes an existing address on PICKUP", () => {
  assert.match(updateOrderFn, /existingOrder\.shippingAddress != null/);
  assert.match(updateOrderFn, /!hasExistingAddress \|\| updates\.shippingAddress !== undefined/);
  assert.match(updateOrderFn, /validateOrderShippingAddressInput\(updates\.shippingAddress\)/);

  // Cambiar a PICKUP no debe borrar la dirección existente bajo ninguna circunstancia.
  assert.doesNotMatch(updateOrderFn, /orderShippingAddress\.delete/);
  assert.doesNotMatch(updateOrderFn, /orderShippingAddress\.deleteMany/);
});

test("updateOrder upserts (not just creates) the shipping address in both write paths (no items / with items)", () => {
  const upsertOccurrences = updateOrderFn.match(/tx\.orderShippingAddress\.upsert/g) ?? [];
  assert.equal(upsertOccurrences.length, 2, "debe haber un upsert en el path sin items y otro en el path con items");
});

test("order detail responses include a full shippingAddress select alongside pickupBranch", () => {
  const pickupBranchOccurrences = (controller.match(/pickupBranch: \{ select: \{ id: true, name: true \} \}/g) ?? []).length;
  // Cada select "completo" de shippingAddress trae recipientName (a diferencia
  // del select liviano de sólo { id: true } que updateOrder usa para saber si
  // el pedido ya tiene dirección, que no cuenta aquí).
  const fullShippingAddressSelectOccurrences = (
    controller.match(/shippingAddress: \{\s*select: \{\s*id: true,\s*recipientName: true,/g) ?? []
  ).length;
  assert.equal(pickupBranchOccurrences, 6);
  assert.equal(fullShippingAddressSelectOccurrences, 6);
  assert.match(controller, /pickupBranch: true,\s*\n\s*shippingAddress: true,/);

  // El select liviano usado sólo para detectar si ya existe dirección.
  assert.match(controller, /shippingAddress: \{ select: \{ id: true \} \}/);
});

test("the branch shipping origin admin routes are registered after the router-wide auth+requireAdmin gate", () => {
  const gateIndex = adminRoutes.indexOf("adminRouter.use(auth, requireAdmin)");
  const getIndex = adminRoutes.indexOf('adminRouter.get("/branches/:branchId/shipping-origin"');
  const putIndex = adminRoutes.indexOf('adminRouter.put("/branches/:branchId/shipping-origin"');

  assert.notEqual(gateIndex, -1);
  assert.notEqual(getIndex, -1);
  assert.notEqual(putIndex, -1);
  assert.ok(gateIndex < getIndex, "GET shipping-origin debe registrarse después del gate de auth+requireAdmin");
  assert.ok(gateIndex < putIndex, "PUT shipping-origin debe registrarse después del gate de auth+requireAdmin");
});
