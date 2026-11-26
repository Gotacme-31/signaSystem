import { useState } from "react";
import { AlertCircle, Download, Loader2, Package, Plus, Trash2, Truck, X } from "lucide-react";
import { useAuth } from "../../auth/useAuth";
import { apiErrorMessage } from "../../api/http";
import { downloadOrderFile } from "../../api/orderFiles";
import {
  buyOrderShipping,
  MAX_SHIPMENT_PACKAGES,
  quoteOrderShipping,
  type OrderShipment,
  type OrderShipmentSummary,
  type QuotedRate,
} from "../../api/shipping";

const BUY_ROLES = ["ADMIN", "STAFF", "COUNTER", "MULTI_COUNTER"];

type PackageDraft = { weightKg: string; lengthCm: string; widthCm: string; heightCm: string };

const EMPTY_PACKAGE: PackageDraft = { weightKg: "", lengthCm: "", widthCm: "", heightCm: "" };

const PACKAGE_FIELDS = [
  ["weightKg", "Peso (kg)"],
  ["lengthCm", "Largo (cm)"],
  ["widthCm", "Ancho (cm)"],
  ["heightCm", "Alto (cm)"],
] as const;

function money(value: number | string) {
  return Number(value).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type Props = {
  orderId: number;
  activeShipment: OrderShipmentSummary | OrderShipment | null;
  onPurchased?: () => void;
  isOrderReady: boolean;
};

export default function OrderShippingPanel({ orderId, activeShipment, onPurchased, isOrderReady }: Props) {
  const { user } = useAuth();
  const canBuy = BUY_ROLES.includes(user?.role ?? "");

  const [shipment, setShipment] = useState<OrderShipmentSummary | OrderShipment | null>(activeShipment);
  const [showQuoteForm, setShowQuoteForm] = useState(false);
  const [packages, setPackages] = useState<PackageDraft[]>([{ ...EMPTY_PACKAGE }]);
  const [rates, setRates] = useState<QuotedRate[] | null>(null);
  const [selectedRate, setSelectedRate] = useState<QuotedRate | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [buying, setBuying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  function parsedPackages() {
    return packages.map((pkg) => ({
      weightKg: Number(pkg.weightKg),
      lengthCm: Number(pkg.lengthCm),
      widthCm: Number(pkg.widthCm),
      heightCm: Number(pkg.heightCm),
    }));
  }

  const dimensionsComplete = parsedPackages().every((pkg) =>
    Object.values(pkg).every((value) => Number.isFinite(value) && value > 0)
  );

  // Cambiar las cajas invalida la cotización: la tarifa mostrada ya no
  // corresponde a lo que se compraría.
  function updatePackages(next: PackageDraft[]) {
    setPackages(next);
    setRates(null);
    setSelectedRate(null);
  }

  async function handleQuote() {
    setError(null);
    setRates(null);
    setSelectedRate(null);
    setQuoting(true);
    try {
      const result = await quoteOrderShipping(orderId, parsedPackages());
      setRates(result.rates);
      if (result.rates.length === 0) {
        setError("Envia.com no devolvió tarifas para estas medidas y direcciones.");
      }
    } catch (e) {
      setError(apiErrorMessage(e, "Error cotizando el envío"));
    } finally {
      setQuoting(false);
    }
  }

  async function handleBuy() {
    if (!selectedRate) return;
    setError(null);
    setBuying(true);
    try {
      const result = await buyOrderShipping(orderId, {
        packages: parsedPackages(),
        carrier: selectedRate.carrier,
        service: selectedRate.service,
      });
      setShipment(result.shipment);
      setSelectedRate(null);
      setRates(null);
      setShowQuoteForm(false);
      onPurchased?.();
    } catch (e) {
      setError(apiErrorMessage(e, "Error comprando la guía"));
    } finally {
      setBuying(false);
    }
  }

  async function handleDownloadLabel() {
    if (!shipment?.orderFileId) return;
    setError(null);
    setDownloading(true);
    try {
      await downloadOrderFile(
        orderId,
        shipment.orderFileId,
        `guia-${shipment.trackingNumber ?? shipment.id}.pdf`
      );
    } catch (e) {
      setError(apiErrorMessage(e, "Error descargando la guía"));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <Truck className="h-4 w-4 text-gray-500" />
        <h3 className="font-semibold text-gray-800">Envío nacional</h3>
      </div>

      {error && (
        <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {shipment ? (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold uppercase text-emerald-700">
              Guía comprada
            </span>
            <span className="font-semibold text-gray-900">
              {shipment.carrier.toUpperCase()} · {shipment.service}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-600">Número de guía:</span>
            <span className="font-mono font-semibold">{shipment.trackingNumber ?? "—"}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-600">Costo del envío:</span>
            <span className="font-semibold">${money(shipment.cost)}</span>
          </div>
          {shipment.packages && shipment.packages.length > 0 && (
            <div className="rounded-lg border border-gray-100 bg-gray-50 p-2">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
                {shipment.packages.length === 1 ? "1 paquete" : `${shipment.packages.length} paquetes`}
              </p>
              <ul className="space-y-0.5 text-xs text-gray-700">
                {shipment.packages.map((pkg) => (
                  <li key={pkg.packageIndex} className="flex justify-between gap-2">
                    <span>
                      Paquete {pkg.packageIndex} de {shipment.packages!.length}
                    </span>
                    <span className="font-mono">
                      {Number(pkg.weightKg)} kg · {Number(pkg.lengthCm)}×{Number(pkg.widthCm)}×
                      {Number(pkg.heightCm)} cm
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {shipment.trackingUrl && (
            <a
              href={shipment.trackingUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-block text-xs font-semibold text-blue-700 underline"
            >
              Ver seguimiento de la paquetería
            </a>
          )}
          {shipment.orderFileId && (
            <button
              type="button"
              onClick={() => void handleDownloadLabel()}
              disabled={downloading}
              className="mt-2 inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Descargar guía (PDF)
            </button>
          )}
          {shipment.orderFileId && (shipment.packages?.length ?? 1) > 1 && (
            <p className="text-xs text-gray-500">
              El PDF trae una etiqueta por paquete: pega cada una en su caja.
            </p>
          )}
        </div>
      ) : !isOrderReady ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          La guía de envío se podrá cotizar y comprar cuando el pedido esté en estado "Listo".
        </p>
      ) : (
        <div className="space-y-3">
          {!showQuoteForm && (
            <button
              type="button"
              onClick={() => setShowQuoteForm(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-600 bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              <Package className="h-4 w-4" />
              Cotizar envío
            </button>
          )}

          {showQuoteForm && (
            <>
              <div className="space-y-2">
                {packages.map((pkg, index) => (
                  <div key={index} className="rounded-lg border border-gray-200 p-2">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-700">
                        Paquete {index + 1}
                        {packages.length > 1 ? ` de ${packages.length}` : ""}
                      </span>
                      {packages.length > 1 && (
                        <button
                          type="button"
                          onClick={() => updatePackages(packages.filter((_, i) => i !== index))}
                          className="inline-flex items-center gap-1 rounded p-1 text-xs text-red-600 hover:bg-red-50"
                          aria-label={`Quitar paquete ${index + 1}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Quitar
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {PACKAGE_FIELDS.map(([field, label]) => (
                        <label key={field} className="text-xs">
                          <span className="mb-1 block font-medium text-gray-600">{label}</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={pkg[field]}
                            onChange={(event) =>
                              updatePackages(
                                packages.map((current, i) =>
                                  i === index ? { ...current, [field]: event.target.value } : current
                                )
                              )
                            }
                            className="w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                {packages.length < MAX_SHIPMENT_PACKAGES && (
                  <button
                    type="button"
                    onClick={() => updatePackages([...packages, { ...EMPTY_PACKAGE }])}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agregar paquete
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleQuote()}
                  disabled={!dimensionsComplete || quoting}
                  className="inline-flex items-center gap-2 rounded-lg border border-blue-600 bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {quoting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Package className="h-4 w-4" />}
                  Cotizar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowQuoteForm(false);
                    setRates(null);
                    setSelectedRate(null);
                    setError(null);
                  }}
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Cancelar
                </button>
              </div>

              {rates && rates.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Opciones disponibles
                  </p>
                  {rates.map((rate, index) => (
                    <label
                      key={`${rate.carrier}-${rate.service}-${index}`}
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 text-sm transition ${
                        selectedRate === rate
                          ? "border-blue-500 bg-blue-50"
                          : "border-gray-200 hover:bg-gray-50"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <input
                          type="radio"
                          name={`rate-${orderId}`}
                          checked={selectedRate === rate}
                          onChange={() => setSelectedRate(rate)}
                          className="mt-1 h-4 w-4"
                          disabled={!canBuy}
                        />
                        <div>
                          <p className="font-semibold text-gray-900">
                            {rate.carrierDescription ?? rate.carrier.toUpperCase()} ·{" "}
                            {rate.serviceDescription ?? rate.service}
                          </p>
                          <p className="text-xs text-gray-500">
                            {rate.deliveryEstimate ?? "Tiempo estimado no disponible"}
                            {rate.deliveryDate ? ` · llega ${rate.deliveryDate}` : ""}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-bold text-gray-900">
                        ${money(rate.price)} {rate.currency}
                      </span>
                    </label>
                  ))}

                  {!canBuy && (
                    <p className="text-xs text-amber-700">
                      Solo ADMIN o STAFF pueden comprar la guía.
                    </p>
                  )}

                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Confirmación explícita: comprar la guía gasta dinero real. */}
      {canBuy && isOrderReady && selectedRate && !shipment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl">
            <div className="flex items-start justify-between border-b bg-amber-50 p-5">
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-amber-100 p-2">
                  <AlertCircle className="h-5 w-5 text-amber-600" />
                </div>
                <div>
                  <h4 className="text-lg font-bold text-gray-900">Confirmar compra de guía</h4>
                  <p className="text-sm text-gray-600">Esta acción genera un cargo real.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRate(null)}
                className="rounded-lg p-1 hover:bg-white/60"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5 text-gray-500" />
              </button>
            </div>

            <div className="space-y-2 p-5 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600">Paquetería:</span>
                <span className="font-semibold">
                  {selectedRate.carrierDescription ?? selectedRate.carrier.toUpperCase()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">Servicio:</span>
                <span className="font-semibold">
                  {selectedRate.serviceDescription ?? selectedRate.service}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">Paquetes:</span>
                <span className="font-semibold">{packages.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600">Costo:</span>
                <span className="font-bold text-gray-900">
                  ${money(selectedRate.price)} {selectedRate.currency}
                </span>
              </div>
              <p className="mt-3 rounded-lg bg-gray-50 p-3 text-xs text-gray-600">
                El costo se sumará al total del pedido sin IVA.
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 border-t bg-gray-50 p-5">
              <button
                type="button"
                onClick={() => setSelectedRate(null)}
                disabled={buying}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleBuy()}
                disabled={buying}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {buying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
                Comprar guía
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
