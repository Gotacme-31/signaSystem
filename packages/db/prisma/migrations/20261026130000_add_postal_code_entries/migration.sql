-- CreateTable
CREATE TABLE "PostalCodeEntry" (
  "id" SERIAL NOT NULL,
  "zipCode" TEXT NOT NULL,
  "colonia" TEXT NOT NULL,
  "tipoAsentamiento" TEXT NOT NULL,
  "municipio" TEXT NOT NULL,
  "estadoNombre" TEXT NOT NULL,
  "ciudad" TEXT NOT NULL,

  CONSTRAINT "PostalCodeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PostalCodeEntry_zipCode_idx" ON "PostalCodeEntry"("zipCode");
