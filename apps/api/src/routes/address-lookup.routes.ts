import { Router } from "express";
import { lookupAddress } from "../controllers/address-lookup.controller";

// Montado en /addresses (ver index.ts). Catálogo de referencia público
// (códigos postales de México), sin datos sensibles — mismo criterio que
// catalog.routes.ts (branches/products) para no exigir auth aquí.
const router = Router();

router.get("/lookup", lookupAddress);

export default router;
