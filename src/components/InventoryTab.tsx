"use client";

import { useState, useTransition, useEffect, useRef } from "react";
import { Search, Plus, IndianRupee, Trash2, Folder, FolderOpen, ChevronRight, FileSpreadsheet, Pencil, ArrowLeftRight } from "lucide-react";
import { Card, Label } from "./ui/Card";
import { ModalShell } from "./ui/ModalShell";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { CUSTOMER_TYPES, cartonCount, formatCartons, formatSizeRange, inr, isShopLocation, pairsFromCartons, skuPresentInWarehouse, skuSearchHaystack, warehouseCountLabel, warehouseLabel, warehousesForInventoryMode } from "@/lib/constants";
import { adjustStock, addSku, importInventoryRows, updateSkuPrices, updatePairsPerCarton, deleteBrandFolder, deleteSku, removeSkuFromWarehouse, removeBrandFromWarehouse, updateSkuDetails, transferStock } from "@/lib/actions";
import type { SkuWithDetails } from "@/lib/actions";
import { parseInventoryWorkbook } from "@/lib/parse-inventory-xlsx";
import { useToast } from "./ui/Toast";

type Warehouse = { id: number; name: string; kind?: string | null };

export type InventoryFocus = {
  warehouseId: number;
  skuId?: number;
  /** Changes on each click so the same product can be re-highlighted. */
  key: number;
};

function StockCell({
  qty,
  onSave,
}: {
  qty: number;
  onSave: (v: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(String(qty));

  if (editing) {
    return (
      <input
        autoFocus
        type="number"
        className="field w-16 p-1 text-center font-mono"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => {
          onSave(Number(val) || 0);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            onSave(Number(val) || 0);
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <button
      onClick={() => {
        setVal(String(qty));
        setEditing(true);
      }}
      className="border rounded-xl px-3 py-1.5 font-semibold min-w-[44px]"
      style={
        qty <= 0
          ? {
              background: "color-mix(in srgb, #E05A5A 16%, var(--surface))",
              color: "#E05A5A",
              borderColor: "color-mix(in srgb, #E05A5A 35%, var(--border))",
            }
          : qty < 8
            ? {
                background: "color-mix(in srgb, #E07A3A 16%, var(--surface))",
                color: "#C77C2C",
                borderColor: "color-mix(in srgb, #E07A3A 35%, var(--border))",
              }
            : {
                background: "var(--surface-soft)",
                color: "var(--text)",
                borderColor: "var(--border-strong)",
              }
      }
    >
      {qty}
    </button>
  );
}

function CartonCell({
  pairs,
  perCarton,
  onSave,
}: {
  pairs: number;
  perCarton: number;
  onSave: (pairs: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const current = cartonCount(pairs, perCarton);
  const [val, setVal] = useState(current == null ? "" : String(current));

  if (!perCarton || perCarton <= 0) {
    return <span className="text-xs themed-muted">Set pairs/ctn</span>;
  }

  if (editing) {
    return (
      <input
        autoFocus
        type="number"
        step="0.1"
        min={0}
        className="field w-16 p-1 text-center font-mono"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => {
          const next = pairsFromCartons(Number(val), perCarton);
          if (next != null) onSave(next);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const next = pairsFromCartons(Number(val), perCarton);
            if (next != null) onSave(next);
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setVal(current == null ? "" : String(current));
        setEditing(true);
      }}
      className="border rounded-xl px-3 py-1.5 font-semibold min-w-[44px] font-mono text-sm"
      style={{
        background: "var(--surface-soft)",
        color: "var(--text)",
        borderColor: "var(--border-strong)",
      }}
    >
      {formatCartons(pairs, perCarton)}
    </button>
  );
}

function PpcCell({
  value,
  onSave,
}: {
  value: number;
  onSave: (v: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(value ? String(value) : "");

  function commit() {
    const n = Number(val);
    onSave(Number.isFinite(n) && n > 0 ? n : 0);
    setEditing(false);
  }

  if (editing) {
    return (
      <input
        autoFocus
        type="number"
        step="0.1"
        min={0}
        className="field w-16 p-1 text-center font-mono"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setVal(value ? String(value) : "");
        setEditing(true);
      }}
      className="border rounded-xl px-3 py-1.5 font-semibold min-w-[44px] font-mono text-sm"
      style={{
        background: "var(--surface-soft)",
        color: "var(--text)",
        borderColor: "var(--border-strong)",
      }}
    >
      {value > 0 ? value : "—"}
    </button>
  );
}

export default function InventoryTab({
  skus,
  warehouses,
  warehouseStats = [],
  initialQuery = "",
  focusTarget = null,
  onFocusHandled,
  mode = "godown",
}: {
  skus: SkuWithDetails[];
  warehouses: Warehouse[];
  warehouseStats?: { id: number; skuCount: number; pairs: number }[];
  initialQuery?: string;
  focusTarget?: InventoryFocus | null;
  onFocusHandled?: () => void;
  mode?: "godown" | "shop";
}) {
  const shop = warehouses.find(isShopLocation);
  const godowns = warehouses.filter((w) => !isShopLocation(w));
  const viewWarehouses = warehousesForInventoryMode(warehouses, mode);
  const transferLocations = warehouses;
  const [warehouseId, setWarehouseId] = useState(
    mode === "shop"
      ? shop?.id
      : focusTarget?.warehouseId && godowns.some((w) => w.id === focusTarget.warehouseId)
        ? focusTarget.warehouseId
        : godowns[0]?.id
  );
  const [query, setQuery] = useState(initialQuery);
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [priceSkuId, setPriceSkuId] = useState<number | null>(null);
  const [highlightSkuId, setHighlightSkuId] = useState<number | null>(
    focusTarget?.skuId ?? null
  );
  const [openBrands, setOpenBrands] = useState<Record<string, boolean>>({});
  const [deleteBrand, setDeleteBrand] = useState<string | null>(null);
  const [editSkuId, setEditSkuId] = useState<number | null>(null);
  const [deleteSkuTarget, setDeleteSkuTarget] = useState<SkuWithDetails | null>(null);
  const [transferSku, setTransferSku] = useState<SkuWithDetails | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (initialQuery) setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (!focusTarget) return;

    const whExists = viewWarehouses.some((w) => w.id === focusTarget.warehouseId);
    if (whExists) setWarehouseId(focusTarget.warehouseId);

    setQuery("");
    setHighlightSkuId(focusTarget.skuId ?? null);
    const focusedSku = focusTarget.skuId
      ? skus.find((s) => s.id === focusTarget.skuId)
      : undefined;
    if (focusedSku) {
      setOpenBrands((prev) => ({ ...prev, [focusedSku.brand]: true }));
    }

    const scrollTimer = window.setTimeout(() => {
      if (focusTarget.skuId) {
        rowRefs.current[focusTarget.skuId]?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }
    }, 120);

    const clearTimer = window.setTimeout(() => {
      setHighlightSkuId(null);
      onFocusHandled?.();
    }, 3200);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [focusTarget?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const effectiveWhId =
    (viewWarehouses.some((w) => w.id === warehouseId) ? warehouseId : viewWarehouses[0]?.id) ?? 0;

  const q = query.toLowerCase().trim();
  const filtered = skus.filter((s) => {
    if (!skuPresentInWarehouse(s, effectiveWhId)) return false;
    return skuSearchHaystack(s).includes(q);
  });

  const brandGroups = filtered.reduce<Record<string, SkuWithDetails[]>>((acc, sku) => {
    const brand = sku.brand.trim() || "Unbranded";
    if (!acc[brand]) acc[brand] = [];
    acc[brand].push(sku);
    return acc;
  }, {});

  const brandNames = Object.keys(brandGroups).sort((a, b) => a.localeCompare(b));

  const priceSku = skus.find((s) => s.id === priceSkuId) || null;
  const editSku = skus.find((s) => s.id === editSkuId) || null;

  function isBrandOpen(brand: string) {
    if (q) return true;
    if (openBrands[brand] !== undefined) return openBrands[brand];
    return brandNames.length <= 1;
  }

  function toggleBrand(brand: string) {
    setOpenBrands((prev) => ({ ...prev, [brand]: !isBrandOpen(brand) }));
  }

  function handleAdjust(catId: number, newQty: number) {
    startTransition(async () => {
      try {
        await adjustStock(catId, effectiveWhId, Math.max(0, newQty));
        toast("Stock updated");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not update stock.", "error");
      }
    });
  }

  function handlePpc(catId: number, ppc: number) {
    startTransition(async () => {
      try {
        await updatePairsPerCarton(catId, ppc);
        toast("Items per carton updated");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not update items per carton.", "error");
      }
    });
  }

  function confirmDeleteSku() {
    if (!deleteSkuTarget) return;
    const target = deleteSkuTarget;
    startTransition(async () => {
      if (mode === "shop") {
        await removeSkuFromWarehouse(target.id, effectiveWhId);
        toast(`Removed ${target.brand} ${target.name} from the shop`, "info");
      } else {
        await deleteSku(target.id);
        toast(`Deleted article ${target.brand} ${target.name}`, "info");
      }
      setDeleteSkuTarget(null);
    });
  }

  function confirmDeleteBrand() {
    if (!deleteBrand) return;
    const name = deleteBrand;
    startTransition(async () => {
      if (mode === "shop") {
        const result = await removeBrandFromWarehouse(name, effectiveWhId);
        toast(`Removed ${name} from the shop (${result.removed} article${result.removed === 1 ? "" : "s"})`, "info");
      } else {
        const result = await deleteBrandFolder(name);
        toast(`Deleted ${name} (${result.deleted} article${result.deleted === 1 ? "" : "s"})`, "info");
      }
      setDeleteBrand(null);
    });
  }

  const selectedCounts = warehouseStats.find((s) => s.id === effectiveWhId);

  return (
    <div>
      <div className="flex justify-between items-center mb-3.5 gap-2.5 flex-wrap">
        <div className="flex gap-2.5 items-center">
          {mode === "shop" ? (
            <div className="text-sm font-semibold themed-title">{shop?.name || "SHOP"}</div>
          ) : (
          <select
            className="field min-w-[240px] w-[320px] max-w-full"
            value={effectiveWhId}
            onChange={(e) => setWarehouseId(Number(e.target.value))}
          >
            {viewWarehouses.map((w) => {
              const counts = warehouseStats.find((s) => s.id === w.id);
              return (
                <option key={w.id} value={w.id}>
                  {counts
                    ? `${w.name} · ${warehouseCountLabel(counts.skuCount, counts.pairs)}`
                    : w.name}
                </option>
              );
            })}
          </select>
          )}
          <div className="relative shrink-0" style={{ width: 360, maxWidth: "100%" }}>
            <Search
              size={14}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 themed-muted pointer-events-none"
            />
            <input
              className="field field-search"
              style={{ width: "100%" }}
              placeholder="Search brand, article, colour, remarks"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="flex gap-2">
          <button className="btn" onClick={() => setShowImport(true)} disabled={viewWarehouses.length === 0}>
            <FileSpreadsheet size={14} className="inline -mt-0.5" /> Import Excel
          </button>
          <button className="btn btn-primary" onClick={() => setShowAdd(true)} disabled={viewWarehouses.length === 0}>
            <Plus size={14} className="inline -mt-0.5" /> Add SKU
          </button>
        </div>
      </div>
      <div className="text-xs themed-muted -mt-1 mb-2">
        {selectedCounts
          ? `${warehouseCountLabel(selectedCounts.skuCount, selectedCounts.pairs)} in this ${mode === "shop" ? "shop" : "godown"}. `
          : null}
        Cartons = full cartons + leftover pairs (150 pairs at 72/carton is 2 + 6). Zero stock is shown in red.
      </div>

      {brandNames.length === 0 ? (
        <Card>
          <div className="py-10 text-center text-sm themed-muted">
            {q
              ? `No articles match this search in this ${mode === "shop" ? "shop" : "godown"}.`
              : mode === "shop"
                ? "Nothing in the shop yet. Import Excel, add an SKU, or transfer stock from a godown."
                : "Nothing listed in this godown yet. Import Excel or add an SKU."}
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-2.5">
          {brandNames.map((brand) => {
            const articles = brandGroups[brand];
            const open = isBrandOpen(brand);
            const pairCount = articles.reduce((sum, sku) => {
              return (
                sum +
                sku.categories.reduce((inner, c) => inner + (sku.stock[effectiveWhId]?.[c.id] ?? 0), 0)
              );
            }, 0);
            return (
              <Card key={brand} className="!p-0 overflow-hidden">
                <div className="flex items-center gap-1 pr-2">
                  <button
                    type="button"
                    className="min-w-0 flex-1 flex items-center gap-3 px-4 py-3.5 text-left border-none"
                    style={{ background: "transparent", color: "var(--text)" }}
                    onClick={() => toggleBrand(brand)}
                  >
                    <ChevronRight
                      size={16}
                      className="themed-muted shrink-0 transition-transform"
                      style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }}
                    />
                    {open ? (
                      <FolderOpen size={18} style={{ color: "var(--accent)" }} />
                    ) : (
                      <Folder size={18} className="themed-muted" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold themed-title">{brand}</div>
                      <div className="text-[11px] themed-muted mt-0.5">
                        {articles.length} article{articles.length === 1 ? "" : "s"} · {pairCount} pairs
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="btn text-xs px-2.5 py-1.5 shrink-0"
                    title={`Delete ${brand}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteBrand(brand);
                    }}
                    style={{ color: "#E05A5A" }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                {open && (
                  <div style={{ borderTop: "1px solid var(--border)" }}>
                    {articles.map((s, idx) => (
                      <div
                        key={s.id}
                        ref={(el) => {
                          rowRefs.current[s.id] = el;
                        }}
                        className={`flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 ${
                          highlightSkuId === s.id ? "inventory-highlight" : ""
                        }`}
                        style={
                          idx < articles.length - 1
                            ? { borderBottom: "1px solid var(--border)" }
                            : undefined
                        }
                      >
                        <div className="min-w-[140px]">
                          <div className="text-[11px] themed-muted mb-0.5">Article</div>
                          <div className="font-semibold themed-title">{s.name}</div>
                          <div className="text-[11px] themed-muted mt-0.5">
                            {s.brand} ·{" "}
                            {s.categories
                              .filter((c) => s.stock[effectiveWhId]?.[c.id] !== undefined)
                              .reduce((n, c) => n + (s.stock[effectiveWhId]?.[c.id] ?? 0), 0)}{" "}
                            pairs
                          </div>
                        </div>
                        <div className="flex-1 min-w-[240px] overflow-x-auto">
                          <table className="w-full text-left">
                            <thead>
                              <tr className="text-[10px] uppercase themed-muted">
                                <th className="font-semibold pb-1 pr-3">Range</th>
                                <th className="font-semibold pb-1 pr-3">Colour</th>
                                <th className="font-semibold pb-1 pr-3">Remarks</th>
                                <th className="font-semibold pb-1 pr-3 text-center">Pairs</th>
                                <th className="font-semibold pb-1 pr-3 text-center" title="How many pairs fit in one carton">
                                  /carton
                                </th>
                                <th className="font-semibold pb-1 pr-3 text-center" title="Full cartons + leftover pairs">
                                  Cartons
                                </th>
                                {CUSTOMER_TYPES.map((t) => (
                                  <th key={t.id} className="font-semibold pb-1 pr-3 text-center">{t.id}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {s.categories
                                .filter((c) => s.stock[effectiveWhId]?.[c.id] !== undefined)
                                .map((c) => {
                                const qty = s.stock[effectiveWhId]?.[c.id] ?? 0;
                                return (
                                  <tr key={c.id}>
                                    <td className="py-1 pr-3 text-sm font-medium themed-title whitespace-nowrap">
                                      {c.label}
                                    </td>
                                    <td className="py-1 pr-3 text-xs themed-muted">{c.colour || "—"}</td>
                                    <td className="py-1 pr-3 text-xs themed-muted">{c.remarks || "—"}</td>
                                    <td className="py-1 pr-3 text-center">
                                      <StockCell
                                        qty={qty}
                                        onSave={(v) => handleAdjust(c.id, v)}
                                      />
                                    </td>
                                    <td className="py-1 pr-3 text-center">
                                      <PpcCell
                                        value={c.pairsPerCarton}
                                        onSave={(v) => handlePpc(c.id, v)}
                                      />
                                    </td>
                                    <td className="py-1 pr-3 text-center whitespace-nowrap">
                                      <CartonCell
                                        pairs={qty}
                                        perCarton={c.pairsPerCarton}
                                        onSave={(v) => handleAdjust(c.id, v)}
                                      />
                                    </td>
                                    {(["A", "B", "C", "D"] as const).map((t) => (
                                      <td key={t} className="py-1 pr-3 text-center text-[11px] font-mono themed-muted whitespace-nowrap">
                                        {c.prices[t] ? inr(c.prices[t]) : "—"}
                                      </td>
                                    ))}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <div className="flex flex-col gap-1.5 shrink-0">
                          <button
                            className="btn text-xs px-2.5 py-1"
                            onClick={() => setEditSkuId(s.id)}
                          >
                            <Pencil size={12} className="inline -mt-0.5" /> Edit
                          </button>
                          {transferLocations.length > 1 && (
                            <button
                              className="btn text-xs px-2.5 py-1"
                              onClick={() => setTransferSku(s)}
                            >
                              <ArrowLeftRight size={12} className="inline -mt-0.5" /> Transfer
                            </button>
                          )}
                          <button
                            className="btn text-xs px-2.5 py-1"
                            onClick={() => setPriceSkuId(s.id)}
                          >
                            <IndianRupee size={12} className="inline -mt-0.5" /> Prices
                          </button>
                          <button
                            className="btn text-xs px-2.5 py-1"
                            style={{ color: "#E05A5A" }}
                            onClick={() => setDeleteSkuTarget(s)}
                          >
                            <Trash2 size={12} className="inline -mt-0.5" /> {mode === "shop" ? "Remove" : "Delete"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {showAdd && (
        <AddSkuModal
          warehouses={warehouses}
          onClose={() => setShowAdd(false)}
        />
      )}
      {showImport && (
        <ImportExcelModal
          warehouses={viewWarehouses}
          onClose={() => setShowImport(false)}
        />
      )}
      {priceSku && (
        <EditPricesModal
          sku={priceSku}
          onClose={() => setPriceSkuId(null)}
        />
      )}
      {editSku && (
        <EditSkuModal
          sku={editSku}
          onClose={() => setEditSkuId(null)}
        />
      )}
      {transferSku && (
        <TransferModal
          sku={transferSku}
          warehouses={transferLocations}
          fromWarehouseId={effectiveWhId}
          onClose={() => setTransferSku(null)}
        />
      )}
      {deleteSkuTarget && (
        <ConfirmDialog
          danger
          title={
            mode === "shop"
              ? `Remove ${deleteSkuTarget.brand} ${deleteSkuTarget.name} from the shop?`
              : `Delete ${deleteSkuTarget.brand} ${deleteSkuTarget.name}?`
          }
          message={
            mode === "shop"
              ? "This only clears shop stock. The article stays in godowns."
              : "This article is removed from every warehouse and the shop. Past bills keep their line items."
          }
          confirmLabel={
            pending ? (mode === "shop" ? "Removing…" : "Deleting…") : mode === "shop" ? "Remove from shop" : "Delete article"
          }
          onConfirm={confirmDeleteSku}
          onCancel={() => setDeleteSkuTarget(null)}
        />
      )}
      {deleteBrand && (
        <ConfirmDialog
          danger
          title={mode === "shop" ? `Remove ${deleteBrand} from the shop?` : `Delete ${deleteBrand}?`}
          message={
            mode === "shop"
              ? `This only clears shop stock for ${
                  skus.filter((s) => (s.brand.trim() || "Unbranded") === deleteBrand).length
                } article(s). Godown stock stays.`
              : `This removes the whole folder and all ${
                  skus.filter((s) => (s.brand.trim() || "Unbranded") === deleteBrand).length
                } articles inside it from every warehouse and the shop. Past bills keep their line items.`
          }
          confirmLabel={
            pending
              ? mode === "shop"
                ? "Removing…"
                : "Deleting…"
              : mode === "shop"
                ? "Remove from shop"
                : "Delete folder"
          }
          onConfirm={confirmDeleteBrand}
          onCancel={() => setDeleteBrand(null)}
        />
      )}
    </div>
  );
}

type SizeDraft = {
  key: number;
  label: string;
  colour: string;
  remarks: string;
  ppc: string;
  A: string;
  B: string;
  C: string;
  D: string;
  qty: string;
};

function defaultSizeRows(): SizeDraft[] {
  return [
    {
      key: 1,
      label: "6-9",
      colour: "",
      remarks: "",
      ppc: "",
      A: "",
      B: "",
      C: "",
      D: "",
      qty: "",
    },
  ];
}

function AddSkuModal({
  warehouses,
  onClose,
}: {
  warehouses: Warehouse[];
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  const [sizes, setSizes] = useState<SizeDraft[]>(defaultSizeRows);
  const nextKey = useRef(2);
  const [stockWhId, setStockWhId] = useState<number | "">("");
  const [applyAll, setApplyAll] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  function updateSize(key: number, patch: Partial<SizeDraft>) {
    setSizes((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function addSize() {
    const key = nextKey.current++;
    setSizes((prev) => [
      ...prev,
      { key, label: "", colour: "", remarks: "", ppc: "", A: "", B: "", C: "", D: "", qty: "" },
    ]);
  }

  function removeSize(key: number) {
    setSizes((prev) => prev.filter((s) => s.key !== key));
  }

  function submit() {
    if (!name.trim() || !brand.trim()) return;
    const named = sizes.filter((s) => s.label.trim());
    if (named.length === 0) {
      toast("Add at least one size range");
      return;
    }

    const categories = named.map((s) => ({
      label: formatSizeRange(s.label),
      colour: s.colour.trim(),
      remarks: s.remarks.trim(),
      pairsPerCarton: Number(s.ppc) || 0,
      priceA: Number(s.A) || 0,
      priceB: Number(s.B) || 0,
      priceC: Number(s.C) || 0,
      priceD: Number(s.D) || 0,
    }));

    if (!applyAll && stockWhId === "") {
      toast("Pick a warehouse for opening stock", "error");
      return;
    }

    const stockWarehouseIds = applyAll
      ? warehouses.map((w) => w.id)
      : stockWhId === ""
        ? []
        : [stockWhId];

    const initialStock: Record<number, number[]> = {};
    warehouses.forEach((w) => {
      initialStock[w.id] = named.map((s) => {
        const qty = Math.max(0, Math.round(Number(s.qty) || 0));
        return stockWarehouseIds.includes(w.id) ? qty : 0;
      });
    });

    startTransition(async () => {
      try {
        await addSku({ name: name.trim(), brand: brand.trim(), categories, initialStock, stockWarehouseIds });
        toast(`SKU "${name.trim()}" added successfully`);
        onClose();
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not add SKU.", "error");
      }
    });
  }

  return (
    <ModalShell title="Add new SKU" onClose={onClose} wide>
      <div className="flex gap-2.5 mb-3">
        <div className="flex-1">
          <Label>SKU name</Label>
          <input className="field" placeholder="e.g. Air Zoom Flex" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex-1">
          <Label>Brand</Label>
          <input className="field" placeholder="e.g. Nike" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </div>
      </div>

      <Label>Size ranges (prices optional)</Label>
      <table className="w-full border-collapse mt-1.5">
        <thead>
          <tr>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Name</th>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Colour</th>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Remarks</th>
            <th className="text-center text-[11px] uppercase themed-muted p-2">Items/carton</th>
            {CUSTOMER_TYPES.map((t) => (
              <th key={t.id} className="text-center text-[11px] uppercase themed-muted p-2">{t.id}</th>
            ))}
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {sizes.map((s) => (
            <tr key={s.key}>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={s.label}
                  placeholder="6*9 or 6-9"
                  onChange={(e) => updateSize(s.key, { label: e.target.value })}
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={s.colour}
                  placeholder="Black"
                  onChange={(e) => updateSize(s.key, { colour: e.target.value })}
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={s.remarks}
                  placeholder="e.g. HAWAI LOOSE"
                  onChange={(e) => updateSize(s.key, { remarks: e.target.value })}
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-center font-mono"
                  type="number"
                  step="0.1"
                  value={s.ppc}
                  placeholder="72"
                  onChange={(e) => updateSize(s.key, { ppc: e.target.value })}
                />
              </td>
              {(["A", "B", "C", "D"] as const).map((t) => (
                <td key={t} className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                  <input
                    className="field text-center font-mono"
                    type="number"
                    value={s[t]}
                    onChange={(e) => updateSize(s.key, { [t]: e.target.value })}
                    placeholder="—"
                  />
                </td>
              ))}
              <td className="p-1.5 text-right" style={{ borderBottom: "1px solid var(--border)" }}>
                <button
                  type="button"
                  className="w-8 h-8 rounded-lg border-none flex items-center justify-center"
                  style={{ background: "color-mix(in srgb, #E05A5A 14%, var(--surface))", color: "#E05A5A" }}
                  title="Remove size range"
                  onClick={() => removeSize(s.key)}
                >
                  <Trash2 size={14} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn text-xs mt-2" onClick={addSize}>
        <Plus size={13} className="inline -mt-0.5" /> Add size range
      </button>

      <div className="mt-4">
        <Label>Opening stock — enter pairs; cartons are calculated from items/carton</Label>
      </div>
      <div className="flex gap-2.5 items-center mb-2">
        <select
          className="field w-[220px]"
          value={stockWhId}
          onChange={(e) => setStockWhId(e.target.value ? Number(e.target.value) : "")}
          disabled={applyAll}
        >
          <option value="">Select warehouse…</option>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{warehouseLabel(w)}</option>)}
        </select>
        {warehouses.length > 1 && (
        <label className="flex items-center gap-1.5 text-xs themed-muted">
          <input type="checkbox" checked={applyAll} onChange={(e) => setApplyAll(e.target.checked)} />
          Apply same qty to all {warehouses.length} warehouses
        </label>
        )}
      </div>
      {sizes.length === 0 ? (
        <div className="text-xs themed-muted py-3">Add a size above to enter opening stock.</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {sizes.map((s) => {
            const qty = Number(s.qty) || 0;
            const ppc = Number(s.ppc) || 0;
            return (
            <div key={s.key} className="rounded-xl p-2.5" style={{ background: "var(--surface-soft)", border: "1px solid var(--border)" }}>
              <div className="text-xs themed-muted mb-1.5 truncate">
                {[s.label.trim() || "Untitled", s.colour.trim()].filter(Boolean).join(" · ")}
              </div>
              <div className="flex gap-2 items-end">
                <div className="flex-1">
                  <div className="text-[10px] uppercase themed-muted mb-1">Pairs</div>
                  <input
                    className="field font-mono text-center"
                    type="number"
                    placeholder="0"
                    value={s.qty}
                    onChange={(e) => updateSize(s.key, { qty: e.target.value })}
                  />
                </div>
                <div className="flex-1">
                  <div className="text-[10px] uppercase themed-muted mb-1">Items/carton</div>
                  <input
                    className="field font-mono text-center"
                    type="number"
                    step="0.1"
                    placeholder="72"
                    value={s.ppc}
                    onChange={(e) => updateSize(s.key, { ppc: e.target.value })}
                  />
                </div>
                <div className="w-[88px]">
                  <div className="text-[10px] uppercase themed-muted mb-1">Cartons</div>
                  <div className="field font-mono text-center flex items-center justify-center" style={{ background: "var(--surface)" }}>
                    {formatCartons(qty, ppc)}
                  </div>
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <div className="flex justify-end gap-2 mt-4">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={pending}>{pending ? "Adding…" : "Add SKU"}</button>
      </div>
    </ModalShell>
  );
}

function EditPricesModal({
  sku,
  onClose,
}: {
  sku: SkuWithDetails;
  onClose: () => void;
}) {
  const [prices, setPrices] = useState(() => {
    const map: Record<number, { A: string; B: string; C: string; D: string; ppc: string }> = {};
    sku.categories.forEach((c) => {
      map[c.id] = {
        A: c.prices.A ? String(c.prices.A) : "",
        B: c.prices.B ? String(c.prices.B) : "",
        C: c.prices.C ? String(c.prices.C) : "",
        D: c.prices.D ? String(c.prices.D) : "",
        ppc: c.pairsPerCarton ? String(c.pairsPerCarton) : "",
      };
    });
    return map;
  });
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  function submit() {
    const cleaned: Record<number, { A: number; B: number; C: number; D: number; pairsPerCarton: number }> = {};
    sku.categories.forEach((c) => {
      cleaned[c.id] = {
        A: Number(prices[c.id].A) || 0,
        B: Number(prices[c.id].B) || 0,
        C: Number(prices[c.id].C) || 0,
        D: Number(prices[c.id].D) || 0,
        pairsPerCarton: Number(prices[c.id].ppc) || 0,
      };
    });
    startTransition(async () => {
      await updateSkuPrices(cleaned);
      toast("Prices updated successfully");
      onClose();
    });
  }

  return (
    <ModalShell title={`${sku.brand} ${sku.name} — prices`} onClose={onClose} wide>
      <Label>Price per size range × customer type (₹) — optional</Label>
      <table className="w-full border-collapse mt-1.5">
        <thead>
          <tr>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Range</th>
            <th className="text-center text-[11px] uppercase themed-muted p-2">Items/carton</th>
            {CUSTOMER_TYPES.map((t) => (
              <th key={t.id} className="text-center text-[11px] uppercase themed-muted p-2">{t.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sku.categories.map((c) => (
            <tr key={c.id}>
              <td className="p-2 text-sm font-semibold" style={{ borderBottom: "1px solid var(--border)" }}>
                {c.label}
                {c.colour ? ` · ${c.colour}` : ""}
                {c.remarks ? ` · ${c.remarks}` : ""}
              </td>
              <td className="p-2" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-center font-mono"
                  type="number"
                  step="0.1"
                  placeholder="—"
                  value={prices[c.id].ppc}
                  onChange={(e) =>
                    setPrices((prev) => ({
                      ...prev,
                      [c.id]: { ...prev[c.id], ppc: e.target.value },
                    }))
                  }
                />
              </td>
              {(["A", "B", "C", "D"] as const).map((t) => (
                <td key={t} className="p-2 border-b border-stone-100">
                  <input
                    className="field text-center font-mono"
                    type="number"
                    placeholder="—"
                    value={prices[c.id][t]}
                    onChange={(e) =>
                      setPrices((prev) => ({
                        ...prev,
                        [c.id]: { ...prev[c.id], [t]: e.target.value },
                      }))
                    }
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="text-xs themed-muted mt-2.5">
        Prices are optional. Leave blank and set them later or enter a price on the bill. Cartons use pairs ÷ pairs/carton (3.8 means the 4th carton is not full).
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={pending}>Save prices</button>
      </div>
    </ModalShell>
  );
}

function ImportExcelModal({
  warehouses,
  onClose,
}: {
  warehouses: Warehouse[];
  onClose: () => void;
}) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof parseInventoryWorkbook>>>([]);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  async function onFile(file: File | undefined) {
    setError("");
    setRows([]);
    setFileName(file?.name || "");
    if (!file) return;
    const buf = await file.arrayBuffer();
    const parsed = parseInventoryWorkbook(buf);
    if (parsed.length === 0) {
      setError("Could not find Company, Article, Size and Stocks columns in the first sheet.");
      return;
    }
    setRows(parsed);
  }

  function submit() {
    if (!warehouseId || rows.length === 0) return;
    startTransition(async () => {
      const result = await importInventoryRows(warehouseId, rows);
      toast(`Imported ${result.created} new rows, updated ${result.updated}.`);
      onClose();
    });
  }

  return (
    <ModalShell title="Import Excel stock" onClose={onClose} wide>
      <p className="text-sm themed-muted mb-3">
        Use a sheet with Company, Article, Size, Stocks, Colour, Remarks, and pairs per carton.
        Size like 6*9 is stored as 6-9. Prices are not required.
      </p>
      <Label>Warehouse for this sheet</Label>
      <select
        className="field mb-3"
        value={warehouseId}
        onChange={(e) => setWarehouseId(Number(e.target.value))}
      >
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      <Label>Excel file</Label>
      <input
        className="field"
        type="file"
        accept=".xlsx,.xls"
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      {error && <div className="text-sm text-red-500 mt-2">{error}</div>}
      {rows.length > 0 && (
        <div className="mt-3 text-sm themed-title">
          {fileName}: {rows.length} row{rows.length === 1 ? "" : "s"} ready
          <div className="max-h-[220px] overflow-auto mt-2 rounded-lg border" style={{ borderColor: "var(--border)" }}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="themed-muted uppercase">
                  <th className="p-2">Company</th>
                  <th className="p-2">Article</th>
                  <th className="p-2">Range</th>
                  <th className="p-2">Colour</th>
                  <th className="p-2">Remarks</th>
                  <th className="p-2">Pairs</th>
                  <th className="p-2">PPC</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 40).map((r, i) => (
                  <tr key={i}>
                    <td className="p-2">{r.brand}</td>
                    <td className="p-2">{r.name}</td>
                    <td className="p-2">{r.size}</td>
                    <td className="p-2">{r.colour || "—"}</td>
                    <td className="p-2">{r.remarks || "—"}</td>
                    <td className="p-2 font-mono">{r.qty}</td>
                    <td className="p-2 font-mono">{r.pairsPerCarton || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 40 && (
            <div className="text-xs themed-muted mt-1">Showing first 40 of {rows.length}.</div>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={pending || rows.length === 0}>
          Import into stock
        </button>
      </div>
    </ModalShell>
  );
}

function EditSkuModal({
  sku,
  onClose,
}: {
  sku: SkuWithDetails;
  onClose: () => void;
}) {
  const nextKey = useRef(-1);
  const [name, setName] = useState(sku.name);
  const [brand, setBrand] = useState(sku.brand);
  const [cats, setCats] = useState(() =>
    sku.categories.map((c) => ({
      key: c.id,
      id: c.id as number | undefined,
      label: c.label,
      colour: c.colour,
      remarks: c.remarks,
      ppc: c.pairsPerCarton ? String(c.pairsPerCarton) : "",
      A: c.prices.A ? String(c.prices.A) : "",
      B: c.prices.B ? String(c.prices.B) : "",
      C: c.prices.C ? String(c.prices.C) : "",
      D: c.prices.D ? String(c.prices.D) : "",
    }))
  );
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  function submit() {
    if (!name.trim() || !brand.trim()) {
      toast("Company and article are required", "error");
      return;
    }
    const named = cats.filter((c) => c.label.trim());
    if (named.length === 0) {
      toast("Keep at least one size range", "error");
      return;
    }
    startTransition(async () => {
      try {
        await updateSkuDetails({
          id: sku.id,
          name,
          brand,
          categories: named.map((c) => ({
            id: c.id,
            label: c.label,
            colour: c.colour,
            remarks: c.remarks,
            pairsPerCarton: Number(c.ppc) || 0,
            priceA: Number(c.A) || 0,
            priceB: Number(c.B) || 0,
            priceC: Number(c.C) || 0,
            priceD: Number(c.D) || 0,
          })),
        });
        toast("Article updated");
        onClose();
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not update article.", "error");
      }
    });
  }

  return (
    <ModalShell title="Edit article" onClose={onClose} wide>
      <div className="flex gap-2.5 mb-3">
        <div className="flex-1">
          <Label>SKU name</Label>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex-1">
          <Label>Brand</Label>
          <input className="field" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </div>
      </div>
      <Label>Size ranges (prices optional)</Label>
      <table className="w-full border-collapse mt-1.5">
        <thead>
          <tr>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Name</th>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Colour</th>
            <th className="text-left text-[11px] uppercase themed-muted p-2">Remarks</th>
            <th className="text-center text-[11px] uppercase themed-muted p-2">Items/carton</th>
            {CUSTOMER_TYPES.map((t) => (
              <th key={t.id} className="text-center text-[11px] uppercase themed-muted p-2">{t.id}</th>
            ))}
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {cats.map((c) => (
            <tr key={c.key}>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={c.label}
                  onChange={(e) =>
                    setCats((prev) => prev.map((row) => (row.key === c.key ? { ...row, label: e.target.value } : row)))
                  }
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={c.colour}
                  onChange={(e) =>
                    setCats((prev) => prev.map((row) => (row.key === c.key ? { ...row, colour: e.target.value } : row)))
                  }
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-sm"
                  value={c.remarks}
                  onChange={(e) =>
                    setCats((prev) => prev.map((row) => (row.key === c.key ? { ...row, remarks: e.target.value } : row)))
                  }
                />
              </td>
              <td className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                <input
                  className="field text-center font-mono"
                  type="number"
                  step="0.1"
                  value={c.ppc}
                  onChange={(e) =>
                    setCats((prev) => prev.map((row) => (row.key === c.key ? { ...row, ppc: e.target.value } : row)))
                  }
                />
              </td>
              {(["A", "B", "C", "D"] as const).map((t) => (
                <td key={t} className="p-1.5" style={{ borderBottom: "1px solid var(--border)" }}>
                  <input
                    className="field text-center font-mono"
                    type="number"
                    value={c[t]}
                    placeholder="—"
                    onChange={(e) =>
                      setCats((prev) => prev.map((row) => (row.key === c.key ? { ...row, [t]: e.target.value } : row)))
                    }
                  />
                </td>
              ))}
              <td className="p-1.5 text-right" style={{ borderBottom: "1px solid var(--border)" }}>
                <button
                  type="button"
                  className="w-8 h-8 rounded-lg border-none flex items-center justify-center"
                  style={{ background: "color-mix(in srgb, #E05A5A 14%, var(--surface))", color: "#E05A5A" }}
                  title="Remove size range"
                  onClick={() => setCats((prev) => prev.filter((row) => row.key !== c.key))}
                >
                  <Trash2 size={14} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        className="btn text-xs mt-2"
        onClick={() => {
          const key = nextKey.current--;
          setCats((prev) => [
            ...prev,
            { key, id: undefined, label: "", colour: "", remarks: "", ppc: "", A: "", B: "", C: "", D: "" },
          ]);
        }}
      >
        <Plus size={13} className="inline -mt-0.5" /> Add size range
      </button>
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={pending}>{pending ? "Saving…" : "Save article"}</button>
      </div>
    </ModalShell>
  );
}

function TransferModal({
  sku,
  warehouses,
  fromWarehouseId,
  onClose,
}: {
  sku: SkuWithDetails;
  warehouses: Warehouse[];
  fromWarehouseId: number;
  onClose: () => void;
}) {
  const [fromId, setFromId] = useState(fromWarehouseId);
  const shopId = warehouses.find(isShopLocation)?.id;
  const [toId, setToId] = useState(() => {
    if (shopId && shopId !== fromWarehouseId) return shopId;
    return warehouses.find((w) => w.id !== fromWarehouseId)?.id ?? warehouses[0]?.id;
  });
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  function submit() {
    if (fromId === toId) {
      toast("Pick two different warehouses.", "error");
      return;
    }
    const moves = sku.categories
      .map((c) => {
        const qty = Math.round(Number(qtys[c.id]) || 0);
        const avail = sku.stock[fromId]?.[c.id] ?? 0;
        return { skuCategoryId: c.id, qty, avail, label: [c.label, c.colour].filter(Boolean).join(" · ") };
      })
      .filter((m) => m.qty > 0);
    if (moves.length === 0) {
      toast("Enter pairs to move", "error");
      return;
    }
    const over = moves.find((m) => m.qty > m.avail);
    if (over) {
      toast(`${over.label} has only ${over.avail} pairs here.`, "error");
      return;
    }
    startTransition(async () => {
      try {
        await transferStock(
          fromId,
          toId,
          moves.map((m) => ({ skuCategoryId: m.skuCategoryId, qty: m.qty }))
        );
        toast("Stock transferred");
        onClose();
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not transfer stock.", "error");
      }
    });
  }

  return (
    <ModalShell title={`Transfer ${sku.brand} ${sku.name}`} onClose={onClose} wide>
      <div className="flex gap-2.5 mb-3">
        <div className="flex-1">
          <Label>From</Label>
          <select className="field" value={fromId} onChange={(e) => setFromId(Number(e.target.value))}>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {isShopLocation(w) ? `${w.name} (shop)` : w.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1">
          <Label>To</Label>
          <select className="field" value={toId} onChange={(e) => setToId(Number(e.target.value))}>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {isShopLocation(w) ? `${w.name} (shop)` : w.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Label>Pairs to move</Label>
      <div className="grid grid-cols-2 gap-2 mt-1.5">
        {sku.categories
          .filter((c) => sku.stock[fromId]?.[c.id] !== undefined)
          .map((c) => {
          const avail = sku.stock[fromId]?.[c.id] ?? 0;
          return (
            <div key={c.id}>
              <div className="text-xs themed-muted mb-1">
                {[c.label, c.colour].filter(Boolean).join(" · ")} · {avail} here
              </div>
              <input
                className="field font-mono text-center"
                type="number"
                min={0}
                max={avail}
                placeholder="0"
                value={qtys[c.id] || ""}
                onChange={(e) => setQtys((p) => ({ ...p, [c.id]: e.target.value }))}
              />
              {Number(qtys[c.id]) > avail && (
                <div className="text-[11px] text-red-500 mt-0.5">Only {avail} pairs available.</div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={pending}>{pending ? "Transferring…" : "Transfer"}</button>
      </div>
    </ModalShell>
  );
}
