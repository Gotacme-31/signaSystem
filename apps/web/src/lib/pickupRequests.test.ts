import assert from "node:assert/strict";
import test from "node:test";
import {
  canRequestPickups,
  countHistoryPickups,
  formatKg,
  formatPickupCost,
  formatPickupWindow,
  pickupDateShiftNotice,
} from "./pickupRequests";

test("countHistoryPickups suma las recolecciones de todas las sucursales", () => {
  assert.equal(countHistoryPickups([]), 0);
  assert.equal(countHistoryPickups([{ pickups: [1, 2] }, { pickups: [] }, { pickups: [3] }]), 3);
});

test("formatPickupCost en pesos mexicanos", () => {
  assert.equal(formatPickupCost(2), "$2.00");
  assert.equal(formatPickupCost(1234.5), "$1,234.50");
});

test("pickupDateShiftNotice: solo avisa si la fecha cambió y nombra los días rechazados", () => {
  assert.equal(pickupDateShiftNotice({ dateShifted: false, requestedDate: "2026-11-27", rejectedDates: [] }), null);
  assert.equal(
    pickupDateShiftNotice({ dateShifted: true, requestedDate: "2026-11-26", rejectedDates: ["2026-11-26"] }),
    "Ojo: la fecha cambió respecto a la vista previa. La paquetería no recolecta el jueves 26 de noviembre, así que se programó para el siguiente día hábil disponible."
  );
  assert.match(
    pickupDateShiftNotice({
      dateShifted: true,
      requestedDate: "2026-12-24",
      rejectedDates: ["2026-12-24", "2026-12-25"],
    })!,
    /no recolecta el jueves 24 de diciembre y viernes 25 de diciembre,/
  );
});

test("recolecciones: mismos roles que comprar guía (COUNTER incluido)", () => {
  for (const role of ["ADMIN", "STAFF", "COUNTER", "MULTI_COUNTER"]) {
    assert.equal(canRequestPickups(role), true, role);
  }
  for (const role of ["PRODUCTION", "PAYMENTS", "", null, undefined]) {
    assert.equal(canRequestPickups(role), false, String(role));
  }
});

test("formatPickupWindow usa la fecha de negocio tal cual, sin zona horaria del navegador", () => {
  assert.equal(
    formatPickupWindow({ date: "2026-11-03", timeFrom: 10, timeTo: 18, sameDay: true }),
    "Hoy, martes 3 de noviembre, de 10:00 a 18:00"
  );
  assert.equal(
    formatPickupWindow({ date: "2026-11-09", timeFrom: 10, timeTo: 18, sameDay: false }),
    "lunes 9 de noviembre, de 10:00 a 18:00"
  );
});

test("formatKg", () => {
  assert.equal(formatKg(6.75), "6.75 kg");
  assert.equal(formatKg(10), "10 kg");
});
