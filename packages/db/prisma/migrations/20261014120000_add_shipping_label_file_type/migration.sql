-- AlterEnum
-- Postgres no permite USAR un valor de enum recién agregado en la misma
-- transacción que lo agrega, y Prisma corre cada archivo de migración en una
-- transacción. Por eso este ADD VALUE va solo, antes de la migración que crea
-- Shipment y la columna shippingCost.
ALTER TYPE "OrderFileType" ADD VALUE 'SHIPPING_LABEL';
