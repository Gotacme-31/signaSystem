import { Router } from "express";
import { auth } from "../middlewares/auth";
import {
  buyOrderShipping,
  getOrderShipping,
  getPickupGroups,
  getPickupHistory,
  postPickupRequest,
  quoteDraftShipping,
  quoteOrderShipping,
} from "../controllers/shipping.controller";

// Montado en /orders (ver index.ts). El gate de roles y de sucursal vive en
// shipping.service.ts, igual que en order-file.service.ts.
const router = Router();

router.post("/:orderId/shipping/quote", auth, quoteOrderShipping);
router.post("/:orderId/shipping/buy", auth, buyOrderShipping);
router.get("/:orderId/shipping", auth, getOrderShipping);

export default router;

// Montado en /shipping (ver index.ts) — sin orderId porque cotiza antes de
// crear el pedido, desde NewOrder.tsx.
export const shippingDraftRouter = Router();

shippingDraftRouter.post("/quote-draft", auth, quoteDraftShipping);

// Recolecciones (pantalla /recolecciones). Roles y sucursal se validan en
// pickup-request.service.ts.
shippingDraftRouter.get("/pickups", auth, getPickupGroups);
shippingDraftRouter.get("/pickups/history", auth, getPickupHistory);
shippingDraftRouter.post("/pickups", auth, postPickupRequest);
