import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Layers, Loader2, Search, X } from 'lucide-react';
import { CONTAINER_TYPES, ContainerType, INTERNAL_REF_PATTERN, Shipment, shipmentLabel } from '../types';
import { invoiceBoxesLabel } from '../lib/parcelBoxes';
import {
  DigiInvoice,
  GroupingResult,
  Parcel,
  NotReceivedInvoice,
  addInvoicesToShipment,
  createShipmentFromInvoices,
  fetchAllParcels,
  fetchDigiInvoices,
  fetchNextInternalRef,
  formatAmount,
  formatDate,
  inputClass,
  isGoodsInvoice,
  isInvoiceReceived,
} from './digiApi';

interface Props {
  mode: 'Air' | 'Sea';
  /** Adds invoices to this shipment; absent = new shipment. */
  shipment?: Shipment | null;
  /** Every shipment: invoices of a shipment "to review" (former model) can be regrouped. */
  shipments: Shipment[];
  /** Invoices checked when the window opens (parcels grouped from the hub board). */
  initialInvoiceIds?: string[];
  onClose: () => void;
  /** emptied: former shipments left without invoice (to delete). */
  onDone: (shipmentId: string, emptied: string[]) => void;
}

const supplierOf = (inv: DigiInvoice) => inv.supplier_display || '—';

/**
 * Supply Chain: groups invoices received at the hub into the shipment to
 * Madagascar (one sale invoice = Réf FA DIGI-NXT). Invoices whose parcels are
 * not all confirmed received need an explicit exception.
 */
export const ShipmentInvoicesModal: React.FC<Props> = ({ mode, shipment, shipments, initialInvoiceIds, onClose, onDone }) => {
  const hub = mode === 'Air' ? 'Orly' : 'Rouen';
  const [invoices, setInvoices] = useState<DigiInvoice[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialInvoiceIds));
  const [onlyReceived, setOnlyReceived] = useState(true);
  const [search, setSearch] = useState('');
  const [refFa, setRefFa] = useState('');
  const [blAwb, setBlAwb] = useState('');
  const [carrier, setCarrier] = useState('');
  const [remarks, setRemarks] = useState('');
  const isSea = mode === 'Sea';
  // Sea: internal ref (suggested next number), shipment type, shipping line, weight
  const [internalRef, setInternalRef] = useState('');
  const [containerType, setContainerType] = useState<ContainerType | ''>('');
  const [shippingLine, setShippingLine] = useState('');
  const [weight, setWeight] = useState('');
  const [exception, setException] = useState<NotReceivedInvoice[] | null>(null);
  /** Parcels received at the hub without invoice, in no shipment: they can go with the invoices. */
  const [looseParcels, setLooseParcels] = useState<Parcel[]>([]);
  const [selectedParcels, setSelectedParcels] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchDigiInvoices()
      .then(setInvoices)
      .catch((err) => setError(err.message));
    const hubCode = mode === 'Air' ? 'ORLY' : 'ROUEN';
    fetchAllParcels()
      .then((d) =>
        setLooseParcels(
          d.parcels.filter(
            (p) => p.invoices.length === 0 && p.status === 'received' && p.destination === hubCode && p.shipment_ids.length === 0
          )
        )
      )
      .catch(() => undefined);
  }, [mode]);

  useEffect(() => {
    if (!isSea || shipment) return;
    // Only a suggestion: typed by hand when it cannot be fetched
    fetchNextInternalRef()
      .then((ref) => setInternalRef((current) => current || ref))
      .catch(() => undefined);
  }, [isSea, shipment]);

  const shipmentById = useMemo(() => new Map(shipments.map((s) => [s.id, s])), [shipments]);

  /** Free = no shipment, a deleted one, or a shipment "to review" of the former model. */
  const inOtherShipment = (inv: DigiInvoice) => {
    if (!inv.shipment_id || !inv.shipment_exists) return null;
    if (inv.shipment_id === shipment?.id) return inv.shipment_id;
    const current = shipmentById.get(inv.shipment_id);
    return current?.needs_review && !current.confirmed_at ? null : inv.shipment_id;
  };

  const candidates = useMemo(
    () =>
      (invoices || []).filter(
        (inv) =>
          isGoodsInvoice(inv) &&
          inv.validation_status !== 'rejected' &&
          !inOtherShipment(inv) &&
          inv.shipment_id !== shipment?.id
      ),
    [invoices, shipmentById, shipment?.id]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return candidates.filter((inv) => {
      if (onlyReceived && !isInvoiceReceived(inv)) return false;
      if (!q) return true;
      return [inv.ref, inv.supplier_display, inv.supplier_name, inv.amazon_order_ref, inv.buyer].some(
        (v) => v && v.toLowerCase().includes(q)
      );
    });
  }, [candidates, onlyReceived, search]);

  const groups = useMemo(() => {
    const map = new Map<string, DigiInvoice[]>();
    visible.forEach((inv) => map.set(supplierOf(inv), [...(map.get(supplierOf(inv)) || []), inv]));
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b, 'fr'));
  }, [visible]);

  const toggle = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const selectable = (inv: DigiInvoice) => inv.validation_status === 'validated';
  // Pre-checked invoices not validated yet stay out
  const selectedInvoices = candidates.filter((i) => selected.has(i.id) && selectable(i));

  const submit = async (force: boolean, mixedDates = false) => {
    setError(null);
    const parcelIds = looseParcels.filter((p) => selectedParcels.has(p.id)).map((p) => p.id);
    // A new shipment needs an invoice; an existing one can take parcels without invoice alone
    if (selectedInvoices.length === 0 && (!shipment || parcelIds.length === 0)) {
      setError(shipment ? 'Cochez les factures ou les colis sans facture à ajouter.' : 'Cochez les factures de l\'expédition.');
      return;
    }
    if (!shipment && isSea && !INTERNAL_REF_PATTERN.test(internalRef.trim())) {
      setError('La réf interne est obligatoire, au format MAR/2026/014.');
      return;
    }
    if (!shipment && !isSea && !refFa.trim()) {
      setError('La réf FA DIGI-NXT (facture de vente) est obligatoire.');
      return;
    }
    if (weight !== '' && !(Number(weight) >= 0)) {
      setError('Le poids total doit être un nombre positif.');
      return;
    }
    setSaving(true);
    try {
      const ids = selectedInvoices.map((i) => i.id);
      const result: GroupingResult = shipment
        ? await addInvoicesToShipment(shipment.id, ids, force, mixedDates, parcelIds)
        : await createShipmentFromInvoices({
            mode,
            ref_fa_digi_nxt: refFa,
            bl_awb: blAwb,
            carrier,
            remarks,
            invoice_ids: ids,
            parcel_ids: parcelIds,
            force,
            mixed_dates: mixedDates,
            ...(isSea
              ? {
                  internal_ref: internalRef.trim(),
                  container_type: containerType,
                  shipping_line: shippingLine,
                  weight_kg: weight === '' ? 0 : Number(weight),
                }
              : {}),
          });
      if ('needsException' in result) setException(result.needsException);
      else if ('mixedDates' in result) {
        const dates = result.mixedDates.map((d) => formatDate(d)).join(', ');
        const ok = window.confirm(
          `Les colis ont été reçus à Orly à des dates différentes : ${dates}.\n` +
            "Une expédition regroupe normalement les colis d'une seule date de réception : vérifiez les factures cochées.\n\n" +
            `Continuer quand même (remise / scan Orly = ${formatDate(result.mixedDates[result.mixedDates.length - 1])}) ?`
        );
        if (ok) {
          setSaving(false);
          return submit(force, true);
        }
      }
      else if ('shipment' in result) onDone(result.shipment.id, result.emptied);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const label = 'font-semibold text-slate-700 dark:text-slate-300';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/60 p-4 backdrop-blur-xs">
      <div className="my-8 w-full max-w-4xl rounded-3xl border border-slate-200 bg-white p-6 text-xs shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#623387] text-white shadow-sm">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                {shipment ? `Ajouter des factures à ${shipmentLabel(shipment)}` : `Nouvelle expédition ${hub} → Madagascar`}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isSea
                  ? `Regroupement des factures reçues à ${hub} : l'expédition est nommée par sa réf interne (MAR/…), la Réf FA DIGI-NXT peut venir plus tard.`
                  : `Regroupement des factures reçues à ${hub} : une expédition = une facture de vente (Réf FA DIGI-NXT).`}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 font-semibold text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </div>
        )}

        {!shipment && (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
            {isSea && (
              <label>
                <span className={label}>Réf interne *</span>
                <input
                  value={internalRef}
                  onChange={(e) => setInternalRef(e.target.value.toUpperCase())}
                  placeholder="MAR/2026/001"
                  className={`${inputClass} font-mono`}
                />
              </label>
            )}
            <label>
              <span className={label}>Réf FA DIGI-NXT{isSea ? ' (si connue)' : ' *'}</span>
              <input value={refFa} onChange={(e) => setRefFa(e.target.value)} className={`${inputClass} font-mono`} />
            </label>
            <label>
              <span className={label}>{mode === 'Air' ? 'LTA' : 'BL'}</span>
              <input value={blAwb} onChange={(e) => setBlAwb(e.target.value)} className={`${inputClass} font-mono`} />
            </label>
            <label>
              <span className={label}>Transitaire</span>
              <input value={carrier} onChange={(e) => setCarrier(e.target.value)} className={inputClass} />
            </label>
            {isSea && (
              <>
                <label>
                  <span className={label}>Type d'envoi</span>
                  <select
                    value={containerType}
                    onChange={(e) => setContainerType(e.target.value as ContainerType | '')}
                    className={inputClass}
                  >
                    <option value="">—</option>
                    {CONTAINER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className={label}>Compagnie maritime</span>
                  <input
                    value={shippingLine}
                    onChange={(e) => setShippingLine(e.target.value)}
                    placeholder="MSC, CMA CGM…"
                    className={inputClass}
                  />
                </label>
                <label>
                  <span className={label}>Poids total (kg)</span>
                  <input
                    type="number"
                    min={0}
                    step="0.1"
                    value={weight}
                    onChange={(e) => setWeight(e.target.value)}
                    className={inputClass}
                  />
                </label>
              </>
            )}
            <label>
              <span className={label}>Remarque</span>
              <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputClass} />
            </label>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Fournisseur, facture, commande Amazon, acheteur…"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={onlyReceived}
              onChange={(e) => setOnlyReceived(e.target.checked)}
              className="h-4 w-4 accent-[#623387]"
            />
            Reçues à {hub} seulement (tous les colis)
          </label>
        </div>

        <div className="mt-3 max-h-[45vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700">
          {invoices === null ? (
            <Loader2 className="m-4 h-5 w-5 animate-spin text-slate-400" />
          ) : groups.length === 0 ? (
            <p className="p-4 text-slate-500">
              {onlyReceived
                ? `Aucune facture reçue à ${hub} en attente d'expédition. Décochez le filtre pour voir les autres (exception).`
                : 'Aucune facture en marchandises disponible.'}
            </p>
          ) : (
            groups.map(([supplier, list]) => {
              const ids = list.filter(selectable).map((i) => i.id);
              const all = ids.length > 0 && ids.every((id) => selected.has(id));
              return (
                <div key={supplier} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                  <label className="flex cursor-pointer items-center gap-2 bg-slate-50 px-3 py-2 font-extrabold dark:bg-slate-800">
                    <input
                      type="checkbox"
                      checked={all}
                      disabled={ids.length === 0}
                      onChange={() => toggle(ids, !all)}
                      className="h-4 w-4 accent-[#623387]"
                    />
                    {supplier}
                    <span className="font-semibold text-slate-500">{list.length} facture(s)</span>
                  </label>
                  {list.map((inv) => {
                    const received = isInvoiceReceived(inv);
                    const legacy = inv.shipment_id && inv.shipment_exists ? inv.shipment_id : null;
                    return (
                      <label
                        key={inv.id}
                        className={`flex items-center gap-2 px-3 py-1.5 ${
                          selectable(inv) ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60' : 'opacity-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(inv.id)}
                          disabled={!selectable(inv)}
                          onChange={() => toggle([inv.id], !selected.has(inv.id))}
                          className="h-4 w-4 accent-[#623387]"
                        />
                        <span className="w-32 font-semibold">{inv.ref || '—'}</span>
                        <span className="w-24 text-slate-500">{formatDate(inv.invoice_date)}</span>
                        <span className="w-28 text-right">
                          {formatAmount(inv.amount_total)} {inv.currency === 'USD' ? '$' : '€'}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            received
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                          }`}
                        >
                          {received
                            ? `Reçue à ${hub}`
                            : inv.parcel_count === 0
                            ? 'Sans colis'
                            : `${inv.parcel_received_count}/${inv.parcel_count} colis reçu(s)`}
                          {invoiceBoxesLabel(inv.box_received_count, inv.box_expected_total) &&
                            ` · ${invoiceBoxesLabel(inv.box_received_count, inv.box_expected_total)}`}
                        </span>
                        {!inv.is_digi && <span className="text-[10px] text-slate-500">hors DIGI</span>}
                        {inv.validation_status === 'pending' && (
                          <span className="text-[10px] font-bold text-amber-700">à valider avant expédition</span>
                        )}
                        {legacy && <span className="text-[10px] text-slate-500">dans {legacy} (à revoir)</span>}
                      </label>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        {looseParcels.length > 0 && (
          <div className="mt-3 rounded-2xl border border-slate-200 dark:border-slate-700">
            <div className="bg-slate-50 px-3 py-2 font-extrabold dark:bg-slate-800">
              Colis reçus à {hub} sans facture
              <span className="ml-2 font-semibold text-slate-500">
                à ajouter si besoin : ils figurent dans le mémo Google Chat de la confirmation
              </span>
            </div>
            <div className="max-h-40 overflow-y-auto">
              {looseParcels.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                  <input
                    type="checkbox"
                    checked={selectedParcels.has(p.id)}
                    onChange={() =>
                      setSelectedParcels((prev) => {
                        const next = new Set(prev);
                        if (next.has(p.id)) next.delete(p.id);
                        else next.add(p.id);
                        return next;
                      })
                    }
                    className="h-4 w-4 accent-[#623387]"
                  />
                  <span className="w-40 font-mono font-semibold">{p.tracking_number || '— (inconnu)'}</span>
                  <span className="w-40">{p.supplier_name || '—'}</span>
                  <span className="text-slate-500">{p.received_at ? `reçu le ${formatDate(p.received_at)}` : ''}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        {exception && (
          <div className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="h-4 w-4" /> Exception Supply Chain : colis pas tous confirmés reçus à {hub}
            </div>
            <ul className="mt-2 list-disc pl-5">
              {exception.map((n) => (
                <li key={n.id}>
                  {n.supplier || '—'} · facture {n.ref || '—'} : {n.parcels_received}/{n.parcels_total} colis reçu(s)
                  {n.incomplete?.length > 0 && ` · ${n.incomplete.join(', ')}`}
                </li>
              ))}
            </ul>
            <p className="mt-2">L'exception sera inscrite dans l'historique de l'expédition, avec votre nom.</p>
            <div className="mt-3 flex gap-2">
              <button
                onClick={() => submit(true)}
                disabled={saving}
                className="flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />} Confirmer l'exception
              </button>
              <button
                onClick={() => setException(null)}
                className="rounded-xl border border-amber-300 px-4 py-2 font-bold text-amber-800 dark:text-amber-200"
              >
                Revoir la sélection
              </button>
            </div>
          </div>
        )}

        {!exception && (
          <div className="mt-5 flex items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <span className="text-slate-500">
              {selectedInvoices.length} facture(s) sélectionnée(s)
              {selectedParcels.size > 0 && ` · ${selectedParcels.size} colis sans facture`}
            </span>
            <div className="flex gap-2">
              <button
                onClick={onClose}
                className="rounded-xl border border-slate-200 px-4 py-2 font-bold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Annuler
              </button>
              <button
                onClick={() => submit(false)}
                disabled={saving || (selectedInvoices.length === 0 && (!shipment || selectedParcels.size === 0))}
                className="flex items-center gap-2 rounded-xl bg-[#623387] px-4 py-2 font-bold text-white hover:bg-[#522870] disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {shipment ? 'Ajouter à l\'expédition' : 'Créer l\'expédition'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
