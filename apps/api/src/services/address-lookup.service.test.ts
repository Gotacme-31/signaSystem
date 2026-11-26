import assert from "node:assert/strict";
import test from "node:test";
import {
  AddressLookupError,
  lookupAddressByZipCode,
  type AddressLookupDeps,
} from "./address-lookup.service";

function buildDeps(options: {
  colonias?: string[];
  geocode?: { city: string; state: string } | null;
  geocodeThrows?: boolean;
} = {}): AddressLookupDeps {
  const colonias = options.colonias ?? [];
  return {
    prisma: {
      postalCodeEntry: {
        findMany: async ({ where }: any) => {
          assert.equal(typeof where.zipCode, "string");
          return colonias.map((colonia) => ({ colonia }));
        },
      },
    },
    geocode: async () => {
      if (options.geocodeThrows) throw new Error("geocodes.envia.com no responde");
      return options.geocode ?? null;
    },
  };
}

test("CP con colonias locales y geocode exitoso: regresa todo combinado", async () => {
  const deps = buildDeps({
    colonias: ["Monterrey Centro", "La Finca", "Monterrey Centro"],
    geocode: { city: "Monterrey", state: "NL" },
  });

  const result = await lookupAddressByZipCode("64000", deps);

  assert.equal(result.found, true);
  assert.equal(result.city, "Monterrey");
  assert.equal(result.state, "NL");
  // Deduplicadas y ordenadas.
  assert.deepEqual(result.colonias, ["La Finca", "Monterrey Centro"]);
});

test("si geocodes.envia.com falla, igual regresa las colonias locales con city/state vacíos", async () => {
  const deps = buildDeps({
    colonias: ["San Ángel", "Los Alpes"],
    geocodeThrows: true,
  });

  const result = await lookupAddressByZipCode("01000", deps);

  assert.equal(result.found, true);
  assert.equal(result.city, null);
  assert.equal(result.state, null);
  assert.deepEqual(result.colonias, ["Los Alpes", "San Ángel"]);
});

test("si geocodes.envia.com regresa null (CP no encontrado ahí) pero sí hay colonias locales, found sigue true", async () => {
  const deps = buildDeps({ colonias: ["Alguna Colonia"], geocode: null });

  const result = await lookupAddressByZipCode("99999", deps);

  assert.equal(result.found, true);
  assert.equal(result.city, null);
  assert.equal(result.state, null);
  assert.deepEqual(result.colonias, ["Alguna Colonia"]);
});

test("CP inexistente en ambas fuentes: found=false, sin tronar (no lanza)", async () => {
  const deps = buildDeps({ colonias: [], geocode: null });

  const result = await lookupAddressByZipCode("00000", deps);

  assert.equal(result.found, false);
  assert.equal(result.city, null);
  assert.equal(result.state, null);
  assert.deepEqual(result.colonias, []);
});

test("zipCode inválido se rechaza antes de consultar cualquier fuente", async () => {
  let calledLocal = false;
  let calledGeocode = false;
  const deps: AddressLookupDeps = {
    prisma: {
      postalCodeEntry: {
        findMany: async () => {
          calledLocal = true;
          return [];
        },
      },
    },
    geocode: async () => {
      calledGeocode = true;
      return null;
    },
  };

  for (const bad of ["", "123", "abcde", "123456"]) {
    await assert.rejects(
      () => lookupAddressByZipCode(bad, deps),
      (error: unknown) => error instanceof AddressLookupError && error.code === "INVALID_ZIP_CODE"
    );
  }
  assert.equal(calledLocal, false);
  assert.equal(calledGeocode, false);
});
