import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelEnviaShipment,
  EnviaApiError,
  getAvailableEnviaCarriersMX,
  resetAvailableCarriersCacheForTests,
} from "./envia-client";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function setEnviaEnv() {
  process.env.ENVIA_API_BASE_URL = "https://api.envia.com/ship";
  process.env.ENVIA_API_TOKEN = "test-token";
}

function restoreEnv() {
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
}

function mockFetchOnce(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      text: async () => JSON.stringify(body),
    } as Response;
  }) as typeof fetch;
  return () => calls;
}

type CapturedRequest = { url: string; method?: string; body?: string };

function mockFetchCapturing(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  const calls: CapturedRequest[] = [];
  globalThis.fetch = (async (url: any, reqInit?: any) => {
    calls.push({ url: String(url), method: reqInit?.method, body: reqInit?.body });
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      text: async () => JSON.stringify(body),
    } as Response;
  }) as typeof fetch;
  return calls;
}

test("getAvailableEnviaCarriersMX filtra solo paqueterías activas y usa carrier_name", async () => {
  setEnviaEnv();
  resetAvailableCarriersCacheForTests();
  mockFetchOnce({
    meta: "carrier",
    data: [
      { carrier_name: "Fedex", status: true },
      { carrier_name: "DHL", status: "active" },
      { carrier_name: "Estafeta", status: false },
      { carrier_name: "Redpack", active: 0 },
      { carrier_name: "", status: true }, // nombre vacío: se ignora
    ],
  });

  const carriers = await getAvailableEnviaCarriersMX();

  assert.deepEqual(carriers.sort(), ["DHL", "Fedex"]);
  restoreEnv();
});

test("getAvailableEnviaCarriersMX cachea en memoria: no repite la llamada dentro del TTL", async () => {
  setEnviaEnv();
  resetAvailableCarriersCacheForTests();
  const getCalls = mockFetchOnce({
    meta: "carrier",
    data: [{ carrier_name: "Fedex", status: true }],
  });

  const t0 = 1_000_000;
  const first = await getAvailableEnviaCarriersMX(t0);
  const second = await getAvailableEnviaCarriersMX(t0 + 1000); // 1s después, dentro del TTL de 1h

  assert.deepEqual(first, ["Fedex"]);
  assert.deepEqual(second, ["Fedex"]);
  assert.equal(getCalls(), 1, "la segunda llamada debe servirse del cache, sin pegarle a Envia otra vez");
  restoreEnv();
});

test("getAvailableEnviaCarriersMX vuelve a consultar Envia después de que el cache expira (TTL de 1h)", async () => {
  setEnviaEnv();
  resetAvailableCarriersCacheForTests();
  const getCalls = mockFetchOnce({
    meta: "carrier",
    data: [{ carrier_name: "Fedex", status: true }],
  });

  const t0 = 1_000_000;
  await getAvailableEnviaCarriersMX(t0);

  // Reemplaza el fetch para la segunda ronda, después de que expiró el TTL.
  const getCallsAfterExpiry = mockFetchOnce({
    meta: "carrier",
    data: [{ carrier_name: "DHL", status: true }],
  });

  const oneHourAndOneMs = 60 * 60 * 1000 + 1;
  const afterExpiry = await getAvailableEnviaCarriersMX(t0 + oneHourAndOneMs);

  assert.deepEqual(afterExpiry, ["DHL"]);
  assert.equal(getCallsAfterExpiry(), 1, "debe volver a pedirle la lista a Envia tras expirar el TTL");
  restoreEnv();
});

test("getAvailableEnviaCarriersMX regresa [] si Envia no trae data, sin lanzar", async () => {
  setEnviaEnv();
  resetAvailableCarriersCacheForTests();
  mockFetchOnce({ meta: "carrier" });

  const carriers = await getAvailableEnviaCarriersMX();

  assert.deepEqual(carriers, []);
  restoreEnv();
});

test("cancelEnviaShipment: éxito confirmado contra el sandbox real — POST /ship/cancel/ con {carrier, trackingNumber}", async () => {
  setEnviaEnv();
  const raw = {
    meta: "cancel",
    data: [{ carrier: "fedex", trackingNumber: "794897755183", refundedAmount: 514.46 }],
  };
  const calls = mockFetchCapturing(raw);

  const result = await cancelEnviaShipment("fedex", "794897755183");

  assert.deepEqual(result, { cancelled: true, raw });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/ship\/cancel\/$/);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body ?? "{}"), {
    carrier: "fedex",
    trackingNumber: "794897755183",
  });
  restoreEnv();
});

test("cancelEnviaShipment: un rechazo de Envia (meta:error, visto en sandbox para guía ya cancelada) se propaga como EnviaApiError con el mensaje real", async () => {
  setEnviaEnv();
  mockFetchOnce({
    meta: "error",
    error: { code: 1115, description: "Invalid Option", message: "Shipment is already canceled" },
  });

  await assert.rejects(
    () => cancelEnviaShipment("fedex", "794897755183"),
    (error: unknown) => error instanceof EnviaApiError && error.message === "Shipment is already canceled"
  );
  restoreEnv();
});

test("cancelEnviaShipment: no asume una sola forma de éxito — un meta inesperado (ni cancel ni error) se reporta como no confirmado, sin lanzar", async () => {
  setEnviaEnv();
  const raw = { meta: "pending_review", data: [] };
  mockFetchOnce(raw);

  const result = await cancelEnviaShipment("fedex", "794897755183");

  assert.deepEqual(result, { cancelled: false, raw });
  restoreEnv();
});
