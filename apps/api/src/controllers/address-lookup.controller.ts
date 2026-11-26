import type { Request, Response } from "express";
import { AddressLookupError, lookupAddressByZipCode } from "../services/address-lookup.service";

// GET /addresses/lookup?zipCode=XXXXX
export async function lookupAddress(req: Request, res: Response) {
  try {
    const zipCode = String(req.query.zipCode ?? "").trim();
    const result = await lookupAddressByZipCode(zipCode);
    return res.json(result);
  } catch (error) {
    if (error instanceof AddressLookupError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error("Error en lookup de dirección por CP", error);
    return res.status(500).json({ error: "Error consultando el código postal" });
  }
}
