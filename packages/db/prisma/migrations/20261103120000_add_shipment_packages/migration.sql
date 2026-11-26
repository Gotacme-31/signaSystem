-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "packageCount" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ShipmentPackage" (
    "id" SERIAL NOT NULL,
    "shipmentId" INTEGER NOT NULL,
    "packageIndex" INTEGER NOT NULL,
    "weightKg" DECIMAL(10,2) NOT NULL,
    "lengthCm" DECIMAL(10,2) NOT NULL,
    "widthCm" DECIMAL(10,2) NOT NULL,
    "heightCm" DECIMAL(10,2) NOT NULL,
    "trackingNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentPackage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentPackage_shipmentId_packageIndex_key" ON "ShipmentPackage"("shipmentId", "packageIndex");

-- AddForeignKey
ALTER TABLE "ShipmentPackage" ADD CONSTRAINT "ShipmentPackage_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

