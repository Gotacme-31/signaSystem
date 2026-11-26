import { apiFetch } from "./http";

export type AddressLookupResult = {
  zipCode: string;
  found: boolean;
  city: string | null;
  state: string | null;
  colonias: string[];
};

export async function lookupAddressByZipCode(zipCode: string): Promise<AddressLookupResult> {
  return apiFetch(`/addresses/lookup?zipCode=${encodeURIComponent(zipCode)}`);
}
