-- AlterEnum
-- El nuevo valor no se USA en esta migración (solo se agrega), así que puede
-- ir en la misma transacción que el ALTER TABLE de abajo.
ALTER TYPE "OrderStage" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "readyAt" TIMESTAMP(3);
