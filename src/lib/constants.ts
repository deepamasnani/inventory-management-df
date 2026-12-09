export const CUSTOMER_TYPES = [
  { id: "A", label: "Type A · Retail" },
  { id: "B", label: "Type B · Wholesale" },
  { id: "C", label: "Type C · Distributor" },
  { id: "D", label: "Type D · Institutional" },
] as const;

export const CAT_LABELS = ["6-9", "5-8", "4-7", "2-5"] as const;

export function inr(n: number): string {
  return "₹" + Math.round(n).toLocaleString("en-IN");
}

export function formatSizeRange(raw: string): string {
  const t = String(raw ?? "").trim();
  if (!t) return "";
  if (/^\d+(?:\.\d+)?$/.test(t)) return String(Number(t));
  const m = t.match(/^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)$/i);
  if (m) {
    const a = String(Number(m[1]));
    const b = String(Number(m[2]));
    return `${a}-${b}`;
  }
  return t.replace(/\*/g, "-");
}

export function cartonCount(pairs: number, perCarton: number): number | null {
  if (!perCarton || perCarton <= 0) return null;
  return Math.round((pairs / perCarton) * 10) / 10;
}

/** Full cartons plus leftover pairs so remainder is never rounded away. */
export function cartonParts(pairs: number, perCarton: number): { full: number; remainder: number } | null {
  if (!perCarton || perCarton <= 0 || !Number.isFinite(pairs)) return null;
  const full = Math.floor(Math.max(0, pairs) / perCarton);
  const remainder = Math.round((Math.max(0, pairs) - full * perCarton) * 1000) / 1000;
  return { full, remainder };
}

export function pairsFromCartons(cartons: number, perCarton: number): number | null {
  if (!perCarton || perCarton <= 0 || !Number.isFinite(cartons) || cartons < 0) return null;
  return Math.max(0, Math.round(cartons * perCarton));
}

export function formatCustomerLabel(name: string, type: string): string {
  return `${name.trim()}- Type-${String(type || "").trim()}`;
}

export function customerSearchHaystack(c: { name: string; type: string }): string {
  return `${c.name} ${formatCustomerLabel(c.name, c.type)} type-${c.type} ${c.type}`.toLowerCase();
}

export function billSearchHaystack(b: {
  id: number;
  invoiceNo: string;
  customerName: string;
  date?: string;
}): string {
  const no = (b.invoiceNo || "").toLowerCase();
  return `${no} ${b.id} inv-${b.id} ${b.customerName} ${b.date || ""}`.toLowerCase();
}

export function formatCartons(pairs: number, perCarton: number): string {
  const parts = cartonParts(pairs, perCarton);
  if (!parts) return "—";
  if (parts.remainder === 0) return String(parts.full);
  return `${parts.full} + ${parts.remainder}`;
}

export function skuSearchHaystack(sku: {
  brand: string;
  name: string;
  categories: { label: string; colour: string; remarks: string }[];
}): string {
  return [
    sku.brand,
    sku.name,
    ...sku.categories.flatMap((c) => [c.label, c.colour, c.remarks]),
  ]
    .join(" ")
    .toLowerCase();
}

export function skuPairsInWarehouse(
  sku: {
    categories: { id: number }[];
    stock: Record<number, Record<number, number>>;
  },
  warehouseId: number
): number {
  const bag = sku.stock[warehouseId];
  if (!bag) return 0;
  return sku.categories.reduce((n, c) => n + (bag[c.id] ?? 0), 0);
}

export function skuPresentInWarehouse(
  sku: {
    categories: { id: number }[];
    stock: Record<number, Record<number, number>>;
  },
  warehouseId: number
): boolean {
  const bag = sku.stock[warehouseId];
  if (!bag) return false;
  return sku.categories.some((c) => bag[c.id] !== undefined);
}

export function skuTotalPairs(sku: {
  categories: { id: number }[];
  stock: Record<number, Record<number, number>>;
}): number {
  return Object.keys(sku.stock).reduce((sum, id) => sum + skuPairsInWarehouse(sku, Number(id)), 0);
}

export function skuStockByWarehouse<T extends { id: number; name: string; kind?: string | null }>(
  sku: {
    categories: { id: number }[];
    stock: Record<number, Record<number, number>>;
  },
  warehouses: T[]
) {
  return warehouses
    .map((w) => ({
      ...w,
      pairs: skuPairsInWarehouse(sku, w.id),
      present: skuPresentInWarehouse(sku, w.id),
    }))
    .filter((w) => w.present);
}

export function categoryStockByWarehouse<T extends { id: number; name: string; kind?: string | null }>(
  sku: { stock: Record<number, Record<number, number>> },
  categoryId: number,
  warehouses: T[]
) {
  return warehouses
    .map((w) => {
      const bag = sku.stock[w.id];
      if (!bag || bag[categoryId] === undefined) return null;
      return { ...w, qty: bag[categoryId] };
    })
    .filter((row): row is T & { qty: number } => row !== null);
}

export function warehouseCountLabel(skuCount: number, pairs: number): string {
  const skuBit = `${skuCount} SKU${skuCount === 1 ? "" : "s"}`;
  const unitBit = `${pairs.toLocaleString("en-IN")} unit${pairs === 1 ? "" : "s"}`;
  return `${skuBit} · ${unitBit}`;
}

export function indiaToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export type CustomerType = "A" | "B" | "C" | "D";

export const WAREHOUSE_KIND_GODOWN = "godown";
export const WAREHOUSE_KIND_SHOP = "shop";

export function isShopLocation(w: { kind?: string | null }): boolean {
  return (w.kind || WAREHOUSE_KIND_GODOWN) === WAREHOUSE_KIND_SHOP;
}

export function warehouseLabel(w: { name: string; kind?: string | null }): string {
  return isShopLocation(w) ? `${w.name} (shop)` : w.name;
}

export function warehousesForInventoryMode<T extends { kind?: string | null }>(
  warehouses: T[],
  mode: "godown" | "shop"
): T[] {
  if (mode === "shop") {
    const shop = warehouses.find(isShopLocation);
    return shop ? [shop] : [];
  }
  return warehouses.filter((w) => !isShopLocation(w));
}

export const LOW_STOCK_BELOW = 8;

export const DEFAULT_ADMIN = {
  username: "admin",
  password: "admin123",
  email: "admin@devfootwear.local",
};
