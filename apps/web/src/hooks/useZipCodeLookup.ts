import { useEffect, useRef, useState } from "react";
import { lookupAddressByZipCode, type AddressLookupResult } from "../api/addresses";

const DEBOUNCE_MS = 400;

type ResolvedLookup = {
  zipCode: string;
  result: AddressLookupResult | null;
};

// Dispara GET /addresses/lookup 400ms después de que el CP queda en 5
// dígitos. Se usa igual en AdminBranches.tsx (origen de sucursal) y
// NewOrder.tsx (dirección de envío del cliente).
//
// `result`/`loading` son derivados en cada render comparando el CP actual
// contra el último CP ya resuelto (`resolved`), en vez de limpiarse con un
// setState síncrono dentro del efecto: así nunca se muestra una colonia
// "vieja" mientras se resuelve un CP nuevo, sin encadenar renders.
export function useZipCodeLookup(zipCode: string) {
  const trimmed = zipCode.trim();
  const isValidZip = /^\d{5}$/.test(trimmed);

  const [resolved, setResolved] = useState<ResolvedLookup | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!isValidZip) return;

    const requestId = ++requestIdRef.current;
    const timeout = setTimeout(() => {
      lookupAddressByZipCode(trimmed)
        .then((data) => {
          if (requestIdRef.current === requestId) setResolved({ zipCode: trimmed, result: data });
        })
        .catch(() => {
          if (requestIdRef.current === requestId) setResolved({ zipCode: trimmed, result: null });
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timeout);
  }, [trimmed, isValidZip]);

  const matchesCurrentZip = isValidZip && resolved?.zipCode === trimmed;

  return {
    result: matchesCurrentZip ? resolved!.result : null,
    loading: isValidZip && !matchesCurrentZip,
  };
}
