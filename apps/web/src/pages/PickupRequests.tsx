import { useCallback, useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, RefreshCw, Truck, X } from "lucide-react";
import { useAuth } from "../auth/useAuth";
import { apiErrorMessage } from "../api/http";
import AdminShell from "../components/admin/AdminShell";
import {
  getPickupGroups,
  getPickupHistory,
  requestPickup,
  type PickupBranch,
  type PickupGroup,
  type PickupGroupsResponse,
  type PickupHistoryBranch,
  type PickupHistoryEntry,
  type PickupHistoryResponse,
  type PickupRequestResult,
} from "../api/pickupRequests";
import {
  canRequestPickups,
  countHistoryPickups,
  formatKg,
  formatPickupCost,
  formatPickupWindow,
  pickupDateShiftNotice,
} from "../lib/pickupRequests";

type PendingConfirmation = { branchName: string; group: PickupGroup };

type PickupTab = "pending" | "scheduled" | "past";

type ShipmentRow = {
  shipmentId: number;
  orderId: number;
  trackingNumber: string | null;
  packageCount: number;
  weightKg: number;
};

// Misma tabla de guías en "Por pedir" y en el historial.
function ShipmentsTable({ shipments }: { shipments: ShipmentRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
            <th className="py-1 pr-3 font-semibold">Pedido</th>
            <th className="py-1 pr-3 font-semibold">Número de guía</th>
            <th className="py-1 pr-3 text-right font-semibold">Paquetes</th>
            <th className="py-1 text-right font-semibold">Peso</th>
          </tr>
        </thead>
        <tbody>
          {shipments.map((shipment) => (
            <tr key={shipment.shipmentId} className="border-t border-gray-100">
              <td className="py-1.5 pr-3 font-semibold text-gray-900">#{shipment.orderId}</td>
              <td className="py-1.5 pr-3 font-mono text-gray-700">{shipment.trackingNumber ?? "—"}</td>
              <td className="py-1.5 pr-3 text-right">{shipment.packageCount}</td>
              <td className="py-1.5 text-right">{formatKg(shipment.weightKg)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Tarjeta de solo lectura: Envia no permite cancelar recolecciones.
function PickupHistoryCard({ pickup }: { pickup: PickupHistoryEntry }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Truck className="h-4 w-4 text-gray-500" />
            <h3 className="font-semibold text-gray-900">{pickup.carrier.toUpperCase()}</h3>
          </div>
          <p className="mt-1 text-sm text-gray-700">{formatPickupWindow(pickup.window)}</p>
        </div>
        <div className="text-right text-sm text-gray-700">
          <p>
            <span className="text-gray-500">Confirmación:</span>{" "}
            <span className="font-mono font-semibold text-gray-900">{pickup.pickupNumber ?? "—"}</span>
          </p>
          {pickup.cost != null && (
            <p>
              <span className="text-gray-500">Costo:</span> {formatPickupCost(pickup.cost)}
            </p>
          )}
          <p>
            {pickup.shipments.length} {pickup.shipments.length === 1 ? "guía" : "guías"} · {pickup.totalPackages}{" "}
            {pickup.totalPackages === 1 ? "paquete" : "paquetes"} · {formatKg(pickup.totalWeightKg)}
          </p>
        </div>
      </div>
      <ShipmentsTable shipments={pickup.shipments} />
    </div>
  );
}

const TABS: Array<{ key: PickupTab; label: string }> = [
  { key: "pending", label: "Por pedir" },
  { key: "scheduled", label: "Programadas" },
  { key: "past", label: "Pasadas" },
];

function supportMessage(group: PickupGroup): string | null {
  if (group.pickupSupport === "UNSUPPORTED") {
    return `${group.carrier.toUpperCase()} no permite solicitar recolección por Envia. Lleva estos paquetes a una sucursal de la paquetería.`;
  }
  if (group.pickupSupport === "UNKNOWN") {
    return "No se pudo verificar con Envia si esta paquetería recolecta. Actualiza en unos minutos.";
  }
  return null;
}

export default function PickupRequests() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === "ADMIN";
  const allowed = canRequestPickups(user?.role);

  const [data, setData] = useState<PickupGroupsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PickupRequestResult | null>(null);
  const [tab, setTab] = useState<PickupTab>("pending");
  const [history, setHistory] = useState<PickupHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getPickupGroups());
    } catch (e) {
      setError(apiErrorMessage(e, "Error cargando las guías para recolección"));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      setHistory(await getPickupHistory());
    } catch (e) {
      setHistoryError(apiErrorMessage(e, "Error cargando el historial de recolecciones"));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (allowed) {
      void load();
      void loadHistory();
    }
  }, [allowed, load, loadHistory]);

  async function handleConfirm() {
    if (!pending) return;
    setRequestError(null);
    setRequesting(true);
    try {
      const result = await requestPickup(pending.group.branchId, pending.group.carrier);
      setLastResult(result);
      setPending(null);
      await Promise.all([load(), loadHistory()]);
    } catch (e) {
      // apiErrorMessage: el mensaje real de Envia (p. ej. "ya hay una
      // recolección programada ese día") es lo que el staff necesita ver.
      setRequestError(apiErrorMessage(e, "Error solicitando la recolección"));
    } finally {
      setRequesting(false);
    }
  }

  if (!allowed) return <Navigate to="/orders" replace />;

  const branches: PickupBranch[] = data?.branches ?? [];
  const scheduledBranches: PickupHistoryBranch[] = history?.scheduled ?? [];
  const pastBranches: PickupHistoryBranch[] = history?.past ?? [];
  const tabCounts: Record<PickupTab, number | null> = {
    pending: data ? branches.reduce((sum, branch) => sum + branch.groups.length, 0) : null,
    scheduled: history ? countHistoryPickups(scheduledBranches) : null,
    past: history ? countHistoryPickups(pastBranches) : null,
  };
  const historyBranches = tab === "scheduled" ? scheduledBranches : pastBranches;
  const refreshing = loading || historyLoading;

  const page = (
    <div className="min-h-screen bg-gray-50 p-4 md:p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!isAdmin && (
              <button
                type="button"
                onClick={() => navigate("/orders")}
                className="rounded-lg border border-gray-300 p-2 text-gray-700 hover:bg-gray-100"
                aria-label="Volver a Pedidos Activos"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Recolecciones</h1>
              <p className="text-sm text-gray-600">
                Pide a la paquetería que pase por las guías ya compradas. Una solicitud por sucursal y paquetería.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void load();
              void loadHistory();
            }}
            disabled={refreshing}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Actualizar
          </button>
        </div>

        <div role="tablist" aria-label="Recolecciones" className="flex gap-1 border-b border-gray-200">
          {TABS.map(({ key, label }) => {
            const active = tab === key;
            const count = tabCounts[key];
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(key)}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${
                  active
                    ? "border-blue-600 text-blue-700"
                    : "border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-800"
                }`}
              >
                {label}
                {count != null && (
                  <span
                    className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
                      active ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {lastResult && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Recolección solicitada a {lastResult.carrier.toUpperCase()} para {formatPickupWindow(lastResult.window)}
              {lastResult.pickupNumber ? ` · Confirmación ${lastResult.pickupNumber}` : ""} ({lastResult.shipmentIds.length}{" "}
              {lastResult.shipmentIds.length === 1 ? "guía" : "guías"}, {lastResult.totalPackages}{" "}
              {lastResult.totalPackages === 1 ? "paquete" : "paquetes"}).
              {pickupDateShiftNotice(lastResult) && (
                <span className="mt-1 block font-semibold text-amber-800">{pickupDateShiftNotice(lastResult)}</span>
              )}
            </span>
          </div>
        )}

        {tab !== "pending" && (
          <>
            {historyError && (
              <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{historyError}</span>
              </div>
            )}

            {historyLoading && !history && (
              <div className="flex items-center gap-2 p-6 text-sm text-gray-600">
                <Loader2 className="h-4 w-4 animate-spin" /> Cargando recolecciones…
              </div>
            )}

            {history && historyBranches.length === 0 && (
              <div className="rounded-xl border border-gray-200 bg-white p-6 text-center text-sm text-gray-600">
                {tab === "scheduled" ? "No hay recolecciones programadas." : "No hay recolecciones pasadas."}
              </div>
            )}

            {historyBranches.map((branch) => (
              <section key={branch.branchId} className="space-y-3">
                <h2 className="text-lg font-semibold text-gray-800">{branch.branchName}</h2>
                {branch.pickups.map((pickup) => (
                  <PickupHistoryCard key={pickup.pickupRequestId} pickup={pickup} />
                ))}
              </section>
            ))}
          </>
        )}

        {tab === "pending" && data && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            <span className="font-semibold">Recolección:</span> {formatPickupWindow(data.window)}.{" "}
            <span className="text-blue-800">
              Se calcula al confirmar: antes de las 11:00 es el mismo día; después, el siguiente día hábil.
            </span>
          </div>
        )}

        {tab === "pending" && error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {tab === "pending" && loading && !data && (
          <div className="flex items-center gap-2 p-6 text-sm text-gray-600">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando guías…
          </div>
        )}

        {tab === "pending" && data && branches.length === 0 && (
          <div className="rounded-xl border border-gray-200 bg-white p-6 text-center text-sm text-gray-600">
            No hay guías compradas pendientes de recolección.
          </div>
        )}

        {tab === "pending" && branches.map((branch) => (
          <section key={branch.branchId} className="space-y-3">
            <h2 className="text-lg font-semibold text-gray-800">{branch.branchName}</h2>

            {branch.groups.map((group) => {
              const blockedMessage = supportMessage(group);
              return (
                <div key={group.carrier} className="rounded-xl border border-gray-200 bg-white p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Truck className="h-4 w-4 text-gray-500" />
                      <h3 className="font-semibold text-gray-900">{group.carrier.toUpperCase()}</h3>
                    </div>
                    <span className="text-sm text-gray-700">
                      {group.shipments.length} {group.shipments.length === 1 ? "guía" : "guías"} ·{" "}
                      {group.totalPackages} {group.totalPackages === 1 ? "paquete" : "paquetes"} ·{" "}
                      {formatKg(group.totalWeightKg)}
                    </span>
                  </div>

                  <ShipmentsTable shipments={group.shipments} />

                  <div className="mt-3">
                    {blockedMessage ? (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                        {blockedMessage}
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setRequestError(null);
                          setPending({ branchName: branch.branchName, group });
                        }}
                        className="inline-flex items-center gap-2 rounded-lg border border-blue-600 bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"
                      >
                        <Truck className="h-4 w-4" />
                        Solicitar recolección
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </div>

      {/* Confirmación explícita: la recolección es un compromiso real con la
          paquetería y puede tener costo; no se puede cancelar desde SIGNA. */}
      {pending && data && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl">
            <div className="flex items-start justify-between border-b bg-amber-50 p-5">
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-amber-100 p-2">
                  <AlertCircle className="h-5 w-5 text-amber-600" />
                </div>
                <div>
                  <h4 className="text-lg font-bold text-gray-900">Confirmar recolección</h4>
                  <p className="text-sm text-gray-600">Puede generar un cargo y no se puede cancelar desde SIGNA.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPending(null)}
                disabled={requesting}
                className="rounded-lg p-1 hover:bg-white/60 disabled:opacity-50"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5 text-gray-500" />
              </button>
            </div>

            <div className="space-y-2 p-5 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-gray-600">Sucursal:</span>
                <span className="font-semibold">{pending.branchName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-gray-600">Paquetería:</span>
                <span className="font-semibold">{pending.group.carrier.toUpperCase()}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-gray-600">Guías / paquetes:</span>
                <span className="font-semibold">
                  {pending.group.shipments.length} / {pending.group.totalPackages}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-gray-600">Peso total:</span>
                <span className="font-semibold">{formatKg(pending.group.totalWeightKg)}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-gray-600">Cuándo:</span>
                <span className="text-right font-semibold">{formatPickupWindow(data.window)}</span>
              </div>
              <p className="mt-3 rounded-lg bg-gray-50 p-3 text-xs text-gray-600">
                Al confirmar se incluyen todas las guías pendientes de esta sucursal y paquetería en ese momento, y la
                fecha se vuelve a calcular (si ya pasaron las 11:00, queda para el siguiente día hábil).
              </p>
              {requestError && (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{requestError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 border-t bg-gray-50 p-5">
              <button
                type="button"
                onClick={() => setPending(null)}
                disabled={requesting}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirm()}
                disabled={requesting}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {requesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
                Solicitar recolección
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return isAdmin ? <AdminShell>{page}</AdminShell> : page;
}
