-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "pickupRequestId" INTEGER;

-- CreateTable
CREATE TABLE "PickupRequest" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "carrier" TEXT NOT NULL,
    "pickupDate" DATE NOT NULL,
    "pickupTimeFrom" INTEGER NOT NULL,
    "pickupTimeTo" INTEGER NOT NULL,
    "totalPackages" INTEGER NOT NULL,
    "totalWeightKg" DECIMAL(10,2) NOT NULL,
    "envioPickupId" TEXT,
    "pickupNumber" TEXT,
    "cost" DECIMAL(12,2),
    "requestedById" INTEGER NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PickupRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PickupRequest_branchId_carrier_idx" ON "PickupRequest"("branchId", "carrier");

-- CreateIndex
CREATE INDEX "Shipment_pickupRequestId_idx" ON "Shipment"("pickupRequestId");

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_pickupRequestId_fkey" FOREIGN KEY ("pickupRequestId") REFERENCES "PickupRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PickupRequest" ADD CONSTRAINT "PickupRequest_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PickupRequest" ADD CONSTRAINT "PickupRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

