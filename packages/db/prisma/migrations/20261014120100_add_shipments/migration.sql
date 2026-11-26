-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('PURCHASED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Order"
ADD COLUMN "shippingCost" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Shipment" (
  "id" SERIAL NOT NULL,
  "orderId" INTEGER NOT NULL,
  "carrier" TEXT NOT NULL,
  "service" TEXT NOT NULL,
  "envioShipmentId" TEXT NOT NULL,
  "trackingNumber" TEXT,
  "trackingUrl" TEXT,
  "cost" DECIMAL(12,2) NOT NULL,
  "status" "ShipmentStatus" NOT NULL DEFAULT 'PURCHASED',
  "orderFileId" INTEGER,
  "purchasedById" INTEGER,
  "purchasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Shipment_cost_check" CHECK ("cost" >= 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_orderFileId_key" ON "Shipment"("orderFileId");
CREATE INDEX "Shipment_orderId_idx" ON "Shipment"("orderId");
CREATE INDEX "Shipment_status_idx" ON "Shipment"("status");

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_orderId_fkey"
FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_orderFileId_fkey"
FOREIGN KEY ("orderFileId") REFERENCES "OrderFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_purchasedById_fkey"
FOREIGN KEY ("purchasedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
