import { Router } from "express";
import { auth } from "../middlewares/auth";
import orderFileRoutes from "./order-file.routes";
import {
  createOrder,
  nextStep,
  listActiveOrders,
  markDelivered,
  markReceived,
  getOrderDetails,
  listOrderItemManualReadyTimes,
  listOrders,
  updateOrder,
  cancelOrder,
  deleteOrder,
  verifyBranchPassword,
  listDeliveredOrders,
  listExpiredOrders,
  getOrderTrackingLink,
  regenerateOrderTrackingLink,
} from "../controllers/order.controller";

const router = Router();

// Crear nuevo pedido
router.post("/", auth, createOrder);

// Listar pedidos activos
router.get("/active", auth, listActiveOrders);

// Listar todos los pedidos (con filtros)
router.get("/", auth, listOrders);

router.get("/delivered", auth, listDeliveredOrders);
router.get("/expired", auth, listExpiredOrders);

// Enlace público de seguimiento para usuarios internos autorizados
router.get("/:id/tracking", auth, getOrderTrackingLink);
router.post("/:id/tracking/regenerate", auth, regenerateOrderTrackingLink);

// Archivos temporales asociados a pedidos
router.use("/:orderId/files", orderFileRoutes);

// Horarios configurados para agenda manual por item
router.get("/order-items/:id/manual-ready-times", auth, listOrderItemManualReadyTimes);

// Obtener detalles de un pedido específico
router.get("/:id", auth, getOrderDetails);

// Actualizar un pedido (PUT completo)
router.put("/:id", auth, updateOrder);

// Cancelar un pedido (soft delete)
router.delete("/:id", auth, cancelOrder);

// Eliminar permanentemente (solo ADMIN) - Ruta específica
router.delete("/:id/permanent", auth, deleteOrder);

// Avanzar paso de producción
router.post("/order-items/:id/next-step", auth, nextStep);

// Marcar pedido como entregado
router.post("/:id/deliver", auth, markDelivered);

// Marcar pedido como recibido (para DELIVERY)
router.post("/:id/received", auth, markReceived);

router.post("/verify-branch-password", auth, verifyBranchPassword);

export default router;
