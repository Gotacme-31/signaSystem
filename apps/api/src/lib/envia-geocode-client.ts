// Cliente delgado para la API pública de geocodificación de Envia.com
// (geocodes.envia.com), NO la API de envíos autenticada (ver envia-client.ts,
// que es un servicio distinto con su propio token). Esta no requiere
// Authorization y solo se usa para resolver city/state en el formato corto
// que la API de envíos espera (ej. "NL"), nunca para cotizar ni comprar.
export type EnviaGeocodeResult = {
  city: string;
  state: string;
};

const DEFAULT_TIMEOUT_MS = 5000;

export async function geocodeZipCodeMX(
  zipCode: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<EnviaGeocodeResult | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `https://geocodes.envia.com/zipcode/MX/${encodeURIComponent(zipCode)}`,
      { signal: controller.signal }
    );
    if (!response.ok) return null;

    const body = await response.json();
    const entry = Array.isArray(body) ? body[0] : null;

    const city = typeof entry?.locality === "string" && entry.locality.trim() ? entry.locality : null;
    const state =
      typeof entry?.state?.code?.["2digit"] === "string" && entry.state.code["2digit"].trim()
        ? entry.state.code["2digit"]
        : null;

    if (!city || !state) return null;
    return { city, state };
  } catch {
    // Servicio externo caído, timeout, respuesta inesperada, etc.: nunca debe
    // tronar el lookup completo, solo degradar a "sin city/state".
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
