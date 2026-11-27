import type { Server as SocketServer } from "socket.io";
import { runOrderExpirationOnce } from "../services/order-expiration.service";

const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;

let started = false;
let running = false;

export function startOrderExpirationJob(io: SocketServer) {
  if (started) return;
  started = true;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runOrderExpirationOnce(io);
      console.log("Expiración de pedidos terminada", {
        checked: result.checked,
        expired: result.expired,
        errors: result.errors.length,
      });
    } catch (error: any) {
      console.error("Error en expiración de pedidos:", error?.message ?? error);
    } finally {
      running = false;
    }
  };

  void run();
  setInterval(run, DEFAULT_INTERVAL_MS).unref?.();
}
