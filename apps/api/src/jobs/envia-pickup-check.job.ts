import type { Server as SocketServer } from "socket.io";
import { runEnviaPickupCheckOnce } from "../services/envia-pickup-check.service";
import { BUSINESS_TIME_ZONE } from "../lib/business-time";

const RUN_HOUR = 18;
const TIME_ZONE = BUSINESS_TIME_ZONE;
const DAY_MS = 24 * 60 * 60 * 1000;

// Milisegundos hasta las próximas 18:00 en hora de Ciudad de México, sin
// depender de la zona horaria del servidor (Railway corre en UTC).
export function msUntilNextRun(now: Date = new Date(), hour = RUN_HOUR, timeZone = TIME_ZONE): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);

  const msIntoLocalDay =
    ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + now.getMilliseconds();
  const delta = hour * 60 * 60 * 1000 - msIntoLocalDay;
  return delta > 0 ? delta : delta + DAY_MS;
}

let started = false;

// Solo se llama desde startServer() en index.ts: importar este módulo (por
// ejemplo, desde una prueba) no arranca ningún timer.
export function startEnviaPickupCheckJob(io: SocketServer) {
  if (started) return;
  started = true;

  const scheduleNext = () => {
    setTimeout(async () => {
      try {
        const result = await runEnviaPickupCheckOnce(io);
        console.log("Chequeo de recolección Envia terminado", {
          checked: result.checked,
          delivered: result.delivered,
          errors: result.errors.length,
        });
      } catch (error: any) {
        console.error("Error en chequeo de recolección Envia:", error?.message ?? error);
      } finally {
        scheduleNext();
      }
    }, msUntilNextRun()).unref?.();
  };

  scheduleNext();
}
