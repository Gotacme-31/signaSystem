import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.cwd(), "../..");
const controller = readFileSync(resolve(root, "apps/api/src/controllers/order.controller.ts"), "utf8");
const service = readFileSync(resolve(root, "apps/api/src/services/shipping.service.ts"), "utf8");
const schema = readFileSync(resolve(root, "packages/db/prisma/schema.prisma"), "utf8");
const enumMigration = readFileSync(
  resolve(root, "packages/db/prisma/migrations/20261014120000_add_shipping_label_file_type/migration.sql"),
  "utf8"
);
const shipmentMigration = readFileSync(
  resolve(root, "packages/db/prisma/migrations/20261014120100_add_shipments/migration.sql"),
  "utf8"
);

const updateStart = controller.indexOf("export async function updateOrder");
const updateEnd = controller.indexOf("export async function cancelOrder", updateStart);
const updateOrderFn = controller.slice(updateStart, updateEnd);

test("el schema y las migraciones de envíos son aditivas, con el ADD VALUE del enum aislado", () => {
  assert.match(schema, /shippingCost Decimal @default\(0\) @db\.Decimal\(12, 2\)/);
  assert.match(schema, /enum ShipmentStatus \{\s*PURCHASED\s*CANCELLED\s*\}/);
  assert.match(schema, /model Shipment \{[\s\S]*?orderFileId\s+Int\?\s+@unique/);
  assert.match(schema, /order\s+Order\s+@relation\(fields: \[orderId\], references: \[id\], onDelete: Cascade\)/);
  assert.match(schema, /orderFile\s+OrderFile\?\s+@relation\(fields: \[orderFileId\], references: \[id\], onDelete: SetNull\)/);
  assert.match(schema, /purchasedBy User\?\s+@relation\(fields: \[purchasedById\], references: \[id\], onDelete: SetNull\)/);
  assert.match(schema, /enum OrderFileType \{[\s\S]*?SHIPPING_LABEL/);

  // Postgres no permite usar un valor de enum nuevo en la misma transacción
  // que lo agrega: el ADD VALUE va en su propio archivo, antes del resto.
  assert.match(enumMigration, /ALTER TYPE "OrderFileType" ADD VALUE 'SHIPPING_LABEL'/);
  assert.doesNotMatch(enumMigration, /CREATE TABLE|ALTER TABLE/);
  assert.doesNotMatch(shipmentMigration, /ADD VALUE/);

  assert.match(shipmentMigration, /ALTER TABLE "Order"\s*\nADD COLUMN "shippingCost" DECIMAL\(12,2\) NOT NULL DEFAULT 0/);
  assert.match(shipmentMigration, /CREATE TYPE "ShipmentStatus" AS ENUM \('PURCHASED', 'CANCELLED'\)/);
  assert.match(shipmentMigration, /CREATE TABLE "Shipment"/);
  assert.match(shipmentMigration, /CREATE UNIQUE INDEX "Shipment_orderFileId_key"/);
  assert.match(shipmentMigration, /"Shipment_orderId_fkey"[\s\S]*?ON DELETE CASCADE/);
  assert.match(shipmentMigration, /"Shipment_orderFileId_fkey"[\s\S]*?ON DELETE SET NULL/);
  assert.match(shipmentMigration, /"Shipment_purchasedById_fkey"[\s\S]*?ON DELETE SET NULL/);
  assert.doesNotMatch(shipmentMigration, /^\s*(UPDATE|DELETE FROM|DROP|TRUNCATE|INSERT)\b/im);
});

test("los dos caminos de updateOrder releen shippingCost bajo el lock y lo suman al total persistido", () => {
  const relecturas = updateOrderFn.match(/select: \{ shippingCost: true \}/g) ?? [];
  assert.equal(relecturas.length, 2, "debe releerse en el path sin items y en el path con items");

  const composiciones = updateOrderFn.match(/composeOrderTotalWithShipping\(/g) ?? [];
  assert.equal(composiciones.length, 2, "ambos caminos deben usar el helper compartido");

  const persistidos = updateOrderFn.match(/total: persistedTotal,/g) ?? [];
  assert.equal(persistidos.length, 2, "ambos caminos deben persistir el total con envío");

  const respondidos = updateOrderFn.match(/total: persistedTotal\.toString\(\)/g) ?? [];
  assert.equal(respondidos.length, 2, "ambos caminos deben responder el total con envío");

  // Ningún camino debe volver a guardar el total de producto pelado.
  assert.doesNotMatch(updateOrderFn, /total: finalTotal,/);
});

test("los pagos siguen cuadrando contra el total de producto, no contra el total con envío", () => {
  const expectativas = updateOrderFn.match(/expectedTotal: finalTotal/g) ?? [];
  assert.equal(expectativas.length, 2);
  assert.doesNotMatch(updateOrderFn, /expectedTotal: persistedTotal/);
});

test("el helper del total vive en shipping.service y nunca aplica IVA sobre el envío", () => {
  assert.match(
    service,
    /export function composeOrderTotalWithShipping\([\s\S]*?return subtotalBeforeTax\.add\(ivaAmount\)\.add\(shippingCost\);/
  );
  // El servicio no debe recalcular IVA en ningún punto.
  assert.doesNotMatch(service, /0\.16/);
});

test("la compra de guía bloquea el Order con SELECT ... FOR UPDATE antes de escribir", () => {
  assert.match(service, /FROM "Order"\s*\n\s*WHERE "id" = \$\{order\.id\}\s*\n\s*FOR UPDATE/);
  const lockIndex = service.indexOf("FOR UPDATE");
  const shipmentCreateIndex = service.indexOf("tx.shipment.create");
  const orderUpdateIndex = service.indexOf("tx.order.update");
  assert.ok(lockIndex < shipmentCreateIndex);
  assert.ok(lockIndex < orderUpdateIndex);
});

test("CORRECCIÓN 1: el re-chequeo de guía existente y la llamada a Envia viven dentro de la misma transacción, después del lock", () => {
  const transactionStart = service.indexOf("deps.prisma.$transaction(");
  // Busca "FOR UPDATE" sólo a partir del inicio de la transacción: el propio
  // comentario explicativo que antecede al código la menciona en prosa.
  const lockIndex = service.indexOf("FOR UPDATE", transactionStart);
  const recheckIndex = service.indexOf("tx.shipment.findFirst", transactionStart);
  const enviaCallIndex = service.indexOf("deps.envia.generateShipment", transactionStart);
  const shipmentCreateIndex = service.indexOf("tx.shipment.create", transactionStart);

  assert.notEqual(transactionStart, -1);
  assert.notEqual(recheckIndex, -1);
  assert.notEqual(enviaCallIndex, -1);

  // Orden exigido: abrir transacción -> lock -> re-chequeo -> Envia -> escritura.
  assert.ok(transactionStart < lockIndex, "el lock debe estar dentro de $transaction");
  assert.ok(lockIndex < recheckIndex, "el re-chequeo debe correr DESPUÉS del lock");
  assert.ok(recheckIndex < enviaCallIndex, "Envia sólo se llama DESPUÉS de pasar el re-chequeo bajo el lock");
  assert.ok(enviaCallIndex < shipmentCreateIndex);

  // No debe quedar ningún chequeo de guía existente ANTES de abrir la transacción.
  const beforeTransaction = service.slice(0, transactionStart);
  assert.doesNotMatch(beforeTransaction, /shipment\.findFirst/);
  assert.doesNotMatch(beforeTransaction, /envia\.generateShipment/);

  // El timeout de la transacción se subió para cubrir la llamada HTTP + descarga del PDF.
  assert.match(service, /\{ timeout: 30000, maxWait: 10000 \}/);
});

test("Fase 3: cancelación de guía implementada vía cancelOrder/deleteOrder, sin webhooks ni endpoint HTTP propio", () => {
  // La cancelación de guía ya existe, pero no como un endpoint de shipping
  // nuevo: se dispara internamente desde cancelOrder/deleteOrder después de
  // que la cancelación/borrado del pedido en SIGNA ya terminó con éxito.
  assert.match(service, /export async function cancelShipmentForOrder/);
  assert.match(service, /export async function cancelKnownEnviaShipment/);
  assert.doesNotMatch(service, /webhook/i);

  assert.match(controller, /cancelShipmentForOrder\(orderId\)/);
  assert.match(controller, /cancelKnownEnviaShipment\(activeShipment\)/);

  const routes = readFileSync(resolve(root, "apps/api/src/routes/shipping.routes.ts"), "utf8");
  assert.doesNotMatch(routes, /cancel|webhook/i);
  assert.match(routes, /router\.post\("\/:orderId\/shipping\/quote"/);
  assert.match(routes, /router\.post\("\/:orderId\/shipping\/buy"/);
  assert.match(routes, /router\.get\("\/:orderId\/shipping"/);
});
