"use client";

import { useState, useEffect, useTransition } from "react";
import { Search, Plus, Trash2, ShoppingCart } from "lucide-react";
import { Card, StitchDivider, Label } from "./ui/Card";
import { Tag } from "./ui/Tag";
import { CUSTOMER_TYPES, categoryStockByWarehouse, customerSearchHaystack, formatCartons, formatCustomerLabel, inr, skuPresentInWarehouse, skuSearchHaystack, skuStockByWarehouse, skuTotalPairs, warehouseLabel } from "@/lib/constants";
import { addCustomer, createBill, type BillInput, type SkuWithDetails } from "@/lib/actions";
import { availableClaim } from "@/lib/bill-credit";
import { useToast } from "./ui/Toast";

type Warehouse = { id: number; name: string; kind?: string | null };
type Customer = { id: number; name: string; type: string; creditBalance: number };

type CartItem = {
  skuCategoryId: number;
  warehouseId: number;
  warehouseName: string;
  skuName: string;
  brand: string;
  categoryLabel: string;
  qty: number;
  price: number;
  subtotal: number;
};

export default function BillingTab({
  skus,
  warehouses,
  warehouseStats: _warehouseStats = [],
  customers,
  onBillCreated,
}: {
  skus: SkuWithDetails[];
  warehouses: Warehouse[];
  warehouseStats?: { id: number; skuCount: number; pairs: number }[];
  customers: Customer[];
  onBillCreated: (bill: any) => void;
}) {
  const [customerId, setCustomerId] = useState<number | "">("");
  const [customerType, setCustomerType] = useState("A");
  const [newCustomerName, setNewCustomerName] = useState("");
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [productQuery, setProductQuery] = useState("");
  const [productOpen, setProductOpen] = useState(false);
  const [activeSku, setActiveSku] = useState<SkuWithDetails | null>(null);
  const [catQty, setCatQty] = useState<Record<number, string>>({});
  const [catPrice, setCatPrice] = useState<Record<number, string>>({});
  const [catWh, setCatWh] = useState<Record<number, number>>({});
  const [cart, setCart] = useState<CartItem[]>([]);
  const [cash, setCash] = useState("");
  const [online, setOnline] = useState("");
  const [discount, setDiscount] = useState("");
  const [claim, setClaim] = useState("");
  const [claimRemark, setClaimRemark] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerOpen, setCustomerOpen] = useState(false);
  const [billType, setBillType] = useState("A");
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  const customer = customers.find((c) => c.id === customerId);
  const claimable = customer ? availableClaim(customer.creditBalance) : 0;
  const cq = customerQuery.trim().toLowerCase();
  const customerMatches = customers.filter((c) => !cq || customerSearchHaystack(c).includes(cq));

  useEffect(() => {
    if (customer) setBillType(customer.type);
  }, [customerId]);

  const inStock = skus.filter((s) => warehouses.some((w) => skuPresentInWarehouse(s, w.id)));
  const filteredSkus = productQuery.length > 0
    ? inStock.filter((s) => skuSearchHaystack(s).includes(productQuery.toLowerCase()))
    : inStock;

  function cartQtyFor(skuCatId: number, warehouseId: number) {
    return cart
      .filter((it) => it.skuCategoryId === skuCatId && it.warehouseId === warehouseId)
      .reduce((a, it) => a + it.qty, 0);
  }

  function defaultWarehouseFor(sku: SkuWithDetails, catId: number) {
    if (catWh[catId] && sku.stock[catWh[catId]]?.[catId] !== undefined) return catWh[catId];
    const rows = categoryStockByWarehouse(sku, catId, warehouses);
    const withStock = [...rows].sort((a, b) => (b.qty - cartQtyFor(catId, b.id)) - (a.qty - cartQtyFor(catId, a.id)));
    return withStock[0]?.id ?? rows[0]?.id;
  }

  function addToCart(sku: SkuWithDetails, cat: SkuWithDetails["categories"][0]) {
    const qty = Number(catQty[cat.id]) || 0;
    if (qty <= 0) return;
    const warehouseId = defaultWarehouseFor(sku, cat.id);
    const wh = warehouses.find((w) => w.id === warehouseId);
    if (!warehouseId || !wh) {
      toast("Pick a warehouse that has this article.", "error");
      return;
    }
    const stockAvail = sku.stock[warehouseId]?.[cat.id] ?? 0;
    const alreadyIn = cartQtyFor(cat.id, warehouseId);
    const finalQty = Math.min(qty, Math.max(stockAvail - alreadyIn, 0));
    if (finalQty <= 0) return;
    const listed = cat.prices[billType as keyof typeof cat.prices] || 0;
    const price = Number(catPrice[cat.id] ?? (listed ? String(listed) : "")) || 0;
    setCart((prev) => [
      ...prev,
      {
        skuCategoryId: cat.id,
        warehouseId,
        warehouseName: warehouseLabel(wh),
        skuName: sku.name,
        brand: sku.brand,
        categoryLabel: [cat.label, cat.colour, cat.remarks].filter(Boolean).join(" · "),
        qty: finalQty,
        price,
        subtotal: finalQty * price,
      },
    ]);
    setCatQty((prev) => ({ ...prev, [cat.id]: "" }));
  }

  const subtotal = cart.reduce((a, it) => a + it.subtotal, 0);
  const discountN = Number(discount) || 0;
  const claimN = Number(claim) || 0;
  const total = Math.max(subtotal - discountN - claimN, 0);
  const cashN = Number(cash) || 0;
  const onlineN = Number(online) || 0;
  const balance = total - cashN - onlineN;

  function handleAddCustomer() {
    if (!newCustomerName.trim()) return;
    startTransition(async () => {
      const c = await addCustomer(newCustomerName.trim(), customerType);
      toast(`Customer "${newCustomerName.trim()}" added`);
      setCustomerId(c.id);
      setShowNewCustomer(false);
      setNewCustomerName("");
    });
  }

  function submitBill() {
    if (!customer || cart.length === 0) return;
    if (claimN > Math.max(0, subtotal - discountN)) {
      toast("Claim cannot be more than the bill after discount.", "error");
      return;
    }
    const warehouseNames = [...new Set(cart.map((it) => it.warehouseName))];
    const input: BillInput = {
      customerId: customer.id,
      customerName: customer.name,
      customerType: billType,
      warehouseId: cart[0].warehouseId,
      warehouseName: warehouseNames.join(" · "),
      items: cart,
      subtotal,
      discount: discountN,
      claim: claimN,
      claimRemark,
      total,
      paidCash: cashN,
      paidOnline: onlineN,
      balance,
    };
    startTransition(async () => {
      try {
        const result = await createBill(input);
        if (!result.ok) {
          toast(result.error, "error");
          return;
        }
        onBillCreated(result.bill);
        setCart([]);
        setCash("");
        setOnline("");
        setDiscount("");
        setClaim("");
        setClaimRemark("");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not save the bill.", "error");
      }
    });
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-4">
      {/* Left — product selection */}
      <div>
        <Card>
          <div>
            <Label>Customer</Label>
            {!showNewCustomer ? (
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    className="field"
                    placeholder="Search customer name…"
                    value={customer ? formatCustomerLabel(customer.name, customer.type) : customerQuery}
                    onChange={(e) => {
                      setCustomerId("");
                      setCustomerQuery(e.target.value);
                      setCustomerOpen(true);
                    }}
                    onFocus={() => setCustomerOpen(true)}
                  />
                  {customerOpen && (
                    <div
                      className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl border max-h-52 overflow-y-auto"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    >
                      {customerMatches.length === 0 ? (
                        <div className="px-3 py-2 text-sm themed-muted">No customer names match.</div>
                      ) : (
                        customerMatches.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className="w-full text-left px-3 py-2 bg-transparent border-none text-sm"
                            onClick={() => {
                              setCustomerId(c.id);
                              setCustomerQuery("");
                              setCustomerOpen(false);
                            }}
                          >
                            {formatCustomerLabel(c.name, c.type)}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <button className="btn" onClick={() => setShowNewCustomer(true)}>+ New</button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input className="field" placeholder="Customer name" value={newCustomerName} onChange={(e) => setNewCustomerName(e.target.value)} />
                <select className="field w-[90px]" value={customerType} onChange={(e) => setCustomerType(e.target.value)}>
                  {CUSTOMER_TYPES.map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
                </select>
                <button className="btn btn-primary" onClick={handleAddCustomer}>Save</button>
              </div>
            )}
            {customer && (
              <div className="mt-2 flex items-center gap-2">
                {customer.creditBalance > 0 && <Tag tone="amber">Existing credit {inr(customer.creditBalance)}</Tag>}
                {customer.creditBalance < 0 && <Tag tone="green">Advance {inr(-customer.creditBalance)}</Tag>}
              </div>
            )}
          </div>

          <div className="mt-3.5">
            <Label>Billing type (sets pricing for this bill)</Label>
            <select className="field" value={billType} onChange={(e) => setBillType(e.target.value)}>
              {CUSTOMER_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
            {customer && billType !== customer.type && (
              <div className="text-[11.5px] text-amber-600 mt-1">
                Different from {customer.name}&apos;s usual type ({customer.type}) — prices below use {billType} for this bill only.
              </div>
            )}
          </div>

          <div className="mt-3.5 relative">
            <Label>Search article</Label>
            <div className="relative">
              <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 themed-muted pointer-events-none" />
              <input
                className="field field-search"
                placeholder="SKU, brand, colour — all warehouses…"
                value={productQuery}
                onFocus={() => setProductOpen(true)}
                onChange={(e) => { setProductQuery(e.target.value); setProductOpen(true); }}
              />
            </div>
            {productOpen && (
              <div className="absolute z-10 top-full left-0 right-0 themed-card border rounded-lg mt-1 max-h-[220px] overflow-y-auto shadow-lg">
                {filteredSkus.length === 0 && (
                  <div className="p-2.5 text-sm themed-muted">No matching articles.</div>
                )}
                {filteredSkus.map((s) => {
                  const byWh = skuStockByWarehouse(s, warehouses);
                  const total = skuTotalPairs(s);
                  return (
                  <div
                    key={s.id}
                    onClick={() => { setActiveSku(s); setProductOpen(false); setProductQuery(""); setCatWh({}); }}
                    className="p-2 px-3 text-sm cursor-pointer themed-title"
                    style={{ borderBottom: "1px solid var(--border)", background: "transparent" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "var(--surface-soft)")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                  >
                    <b>{s.name}</b> <span className="themed-muted">· {s.brand}</span>
                    <div className="text-[11px] themed-muted font-mono">
                      {total.toLocaleString("en-IN")} pairs overall
                      {byWh.length > 0 ? ` · ${byWh.map((w) => `${warehouseLabel(w)} ${w.pairs}`).join(" · ")}` : ""}
                    </div>
                    {s.categories.some((c) => c.remarks || c.colour) && (
                      <div className="text-[11px] themed-muted truncate">
                        {s.categories
                          .map((c) => [c.colour, c.remarks].filter(Boolean).join(" "))
                          .filter(Boolean)
                          .slice(0, 2)
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          {activeSku && (
            <div className="mt-3.5 rounded-lg p-3" style={{ border: "1px dashed var(--border-strong)" }}>
              <div className="font-semibold mb-1 themed-title">
                {activeSku.brand} {activeSku.name}{" "}
                <span className="text-[11px] themed-muted font-mono">· pricing for {billType}</span>
              </div>
              <div className="text-[11.5px] themed-muted font-mono mb-2">
                {skuTotalPairs(activeSku).toLocaleString("en-IN")} pairs overall
                {" · "}
                {skuStockByWarehouse(activeSku, warehouses)
                  .map((w) => `${warehouseLabel(w)} ${w.pairs}`)
                  .join(" · ") || "no warehouse stock"}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {activeSku.categories
                  .filter((c) => categoryStockByWarehouse(activeSku, c.id, warehouses).length > 0)
                  .map((c) => {
                  const whRows = categoryStockByWarehouse(activeSku, c.id, warehouses);
                  const selectedWh = defaultWarehouseFor(activeSku, c.id);
                  const overall = whRows.reduce((n, w) => n + w.qty, 0);
                  const avail = selectedWh
                    ? (activeSku.stock[selectedWh]?.[c.id] ?? 0) - cartQtyFor(c.id, selectedWh)
                    : 0;
                  const listed = c.prices[billType as keyof typeof c.prices] || 0;
                  return (
                    <div
                      key={c.id}
                      className={`rounded-md p-2 ${avail <= 0 ? "opacity-50" : ""}`}
                      style={{ border: "1px solid var(--border-strong)" }}
                    >
                      <div className="text-xs font-semibold themed-title">{c.label}{c.colour ? ` · ${c.colour}` : ""}</div>
                      {c.remarks ? <div className="text-[11px] themed-muted">{c.remarks}</div> : null}
                      <div className="text-xs themed-muted font-mono">
                        {overall} pairs overall
                        {c.pairsPerCarton > 0 ? ` · ${formatCartons(overall, c.pairsPerCarton)} ctn` : ""}
                      </div>
                      <div className="text-[11px] themed-muted font-mono mt-0.5">
                        {whRows.map((w) => `${warehouseLabel(w)} ${w.qty}`).join(" · ")}
                      </div>
                      <div className="text-[11px] themed-muted mt-1.5">Fulfil from</div>
                      <select
                        className="field text-sm p-1 mt-0.5"
                        value={selectedWh ?? ""}
                        onChange={(e) => setCatWh((p) => ({ ...p, [c.id]: Number(e.target.value) }))}
                      >
                        {whRows.map((w) => (
                          <option key={w.id} value={w.id}>
                            {warehouseLabel(w)} · {w.qty - cartQtyFor(c.id, w.id)} left
                          </option>
                        ))}
                      </select>
                      <input
                        className="field text-sm p-1 mt-1.5 font-mono"
                        type="number"
                        placeholder={listed ? `Price ${listed}` : "Price (optional)"}
                        disabled={avail <= 0}
                        value={catPrice[c.id] ?? (listed ? String(listed) : "")}
                        onChange={(e) => setCatPrice((p) => ({ ...p, [c.id]: e.target.value }))}
                      />
                      <div className="flex gap-1.5 mt-1.5">
                        <input
                          className="field text-sm p-1"
                          type="number"
                          placeholder="qty"
                          disabled={avail <= 0}
                          value={catQty[c.id] || ""}
                          onChange={(e) => setCatQty((p) => ({ ...p, [c.id]: e.target.value }))}
                        />
                        <button className="btn" disabled={avail <= 0} onClick={() => addToCart(activeSku, c)}>
                          <Plus size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Right — cart & totals */}
      <div>
        <Card>
          <div className="font-display font-semibold text-[15px] flex items-center gap-2 themed-title">
            Bill cart
            {cart.length > 0 && (
              <span
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                style={{ background: "var(--color-brand-soft)", color: "var(--accent)" }}
              >
                {cart.length} item{cart.length !== 1 ? "s" : ""} · {cart.reduce((a, it) => a + it.qty, 0)} pairs
              </span>
            )}
          </div>
          <StitchDivider />
          {cart.length === 0 ? (
            <div className="text-center py-6">
              <ShoppingCart size={28} className="mx-auto themed-muted mb-2" />
              <div className="text-sm themed-muted">Cart is empty</div>
              <div className="text-xs themed-muted mt-1">Search an article, pick the warehouse that has it, then add sizes</div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {cart.map((it, i) => (
                <div key={i} className="flex justify-between items-center text-sm">
                  <div>
                    <div className="font-semibold themed-title">
                      {it.brand} {it.skuName}{" "}
                      <span className="themed-muted font-normal">· {it.categoryLabel}</span>
                    </div>
                    <div className="text-[11px] themed-muted">{it.warehouseName}</div>
                    <div className="text-[11.5px] themed-muted font-mono flex items-center gap-1">
                      {it.qty} ×
                      <input
                        className="field w-20 p-0.5 text-center font-mono"
                        type="number"
                        value={it.price || ""}
                        placeholder="₹"
                        onChange={(e) => {
                          const price = Number(e.target.value) || 0;
                          setCart((prev) =>
                            prev.map((row, j) =>
                              j === i ? { ...row, price, subtotal: row.qty * price } : row
                            )
                          );
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold themed-title">{inr(it.subtotal)}</span>
                    <button onClick={() => setCart((prev) => prev.filter((_, j) => j !== i))} className="text-red-500 bg-transparent border-none">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <StitchDivider />

          <div className="flex gap-2.5 mb-2.5">
            <div className="flex-1">
              <Label>Discount (₹)</Label>
              <input className="field font-mono" type="number" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
            </div>
            <div className="flex-1">
              <Label>Claim (₹)</Label>
              <input className="field font-mono" type="number" value={claim} onChange={(e) => setClaim(e.target.value)} placeholder="0" />
            </div>
          </div>
          {claimN > 0 && (
            <div className="mb-2.5">
              <Label>Claim remark</Label>
              <input
                className="field"
                placeholder="Why this claim is applied"
                value={claimRemark}
                onChange={(e) => setClaimRemark(e.target.value)}
              />
            </div>
          )}

          {customer && (
            <div className="text-[11.5px] themed-muted -mt-1 mb-2.5">
              {customer.creditBalance > 0 ? (
                <>
                  Claim comes off this bill. Up to <b className="font-mono">{inr(claimable)}</b> of {customer.name}&apos;s outstanding credit is used first; any extra is a defect / extra discount on this invoice only.
                </>
              ) : customer.creditBalance < 0 ? (
                <>
                  Claim comes off this bill. Up to <b className="font-mono">{inr(claimable)}</b> of {customer.name}&apos;s advance is used first; any extra is a defect / extra discount on this invoice only.
                </>
              ) : (
                "Claim comes off this bill (defect or extra discount). This customer has no credit or advance, so the ledger is unchanged."
              )}
            </div>
          )}

          <div className="flex flex-col gap-1 text-sm mb-2.5">
            <div className="flex justify-between themed-muted">
              <span>Subtotal</span><span className="font-mono">{inr(subtotal)}</span>
            </div>
            {discountN > 0 && (
              <div className="flex justify-between themed-muted">
                <span>Discount</span><span className="font-mono">−{inr(discountN)}</span>
              </div>
            )}
            {claimN > 0 && (
              <div className="flex justify-between themed-muted">
                <span>Claim applied</span><span className="font-mono">−{inr(claimN)}</span>
              </div>
            )}
          </div>

          <div className="flex justify-between text-base font-bold mb-3 themed-title">
            <span>Total payable</span><span className="font-mono">{inr(total)}</span>
          </div>

          <Label>Paid in cash (₹)</Label>
          <input className="field font-mono mb-2.5" type="number" value={cash} onChange={(e) => setCash(e.target.value)} placeholder="0" />
          <Label>Paid online (₹)</Label>
          <input className="field font-mono" type="number" value={online} onChange={(e) => setOnline(e.target.value)} placeholder="0" />

          <div
            className="mt-3 p-2.5 rounded-md text-sm themed-title"
            style={{
              background:
                balance > 0
                  ? "color-mix(in srgb, #E07A3A 16%, var(--surface))"
                  : balance < 0
                    ? "color-mix(in srgb, #1F9B5A 16%, var(--surface))"
                    : "var(--surface-soft)",
            }}
          >
            {balance > 0 && <span>Balance due — <b className="font-mono">{inr(balance)}</b> is this bill&apos;s credit.</span>}
            {balance < 0 && <span>Overpaid by <b className="font-mono">{inr(-balance)}</b> — recorded as advance.</span>}
            {balance === 0 && claimN > 0 && claimable > 0 && (
              <span>Bill paid. {inr(Math.min(claimN, claimable))} comes off the ledger{claimN > claimable ? `; ${inr(claimN - claimable)} is this bill only` : ""}.</span>
            )}
            {balance === 0 && claimN > 0 && claimable === 0 && (
              <span>Bill paid. Claim of {inr(claimN)} is a defect / extra discount on this bill only.</span>
            )}
            {balance === 0 && claimN === 0 && <span>Fully paid — no credit change.</span>}
          </div>

          <button
            className="btn btn-primary w-full mt-3.5 py-2.5"
            disabled={!customer || cart.length === 0 || pending}
            onClick={submitBill}
          >
            Complete bill & generate print copy
          </button>
        </Card>
      </div>
    </div>
  );
}
