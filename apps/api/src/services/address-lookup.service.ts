import { prisma } from "../lib/prisma";
import { geocodeZipCodeMX, type EnviaGeocodeResult } from "../lib/envia-geocode-client";

export class AddressLookupError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message);
    this.name = "AddressLookupError";
  }
}

export type AddressLookupPrismaClient = {
  postalCodeEntry: {
    findMany: (args: any) => Promise<Array<{ colonia: string }>>;
  };
};

export type AddressLookupDeps = {
  prisma: AddressLookupPrismaClient;
  geocode: (zipCode: string) => Promise<EnviaGeocodeResult | null>;
};

function defaultDeps(): AddressLookupDeps {
  return {
    prisma: prisma as unknown as AddressLookupPrismaClient,
    geocode: geocodeZipCodeMX,
  };
}

export type AddressLookupResult = {
  zipCode: string;
  found: boolean;
  city: string | null;
  state: string | null;
  colonias: string[];
};

// Combina las dos fuentes: el catálogo local de SEPOMEX (colonias) y
// geocodes.envia.com (city/state en el formato corto que la API de envíos
// espera). Las dos se consultan en paralelo y son independientes entre sí:
// si Envia falla o tarda, igual regresamos las colonias que sí encontramos
// localmente — nunca tronamos el lookup completo por el servicio externo.
export async function lookupAddressByZipCode(
  zipCode: string,
  deps: AddressLookupDeps = defaultDeps()
): Promise<AddressLookupResult> {
  if (!/^\d{5}$/.test(zipCode)) {
    throw new AddressLookupError("zipCode debe tener 5 dígitos", 400, "INVALID_ZIP_CODE");
  }

  const [geocodeResult, localEntries] = await Promise.all([
    deps.geocode(zipCode).catch(() => null),
    deps.prisma.postalCodeEntry.findMany({
      where: { zipCode },
      select: { colonia: true },
    }),
  ]);

  const colonias = Array.from(new Set(localEntries.map((entry) => entry.colonia))).sort((a, b) =>
    a.localeCompare(b, "es")
  );

  return {
    zipCode,
    found: colonias.length > 0 || geocodeResult !== null,
    city: geocodeResult?.city ?? null,
    state: geocodeResult?.state ?? null,
    colonias,
  };
}
