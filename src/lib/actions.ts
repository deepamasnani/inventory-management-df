"use server";

import { db } from "@/db";
import {
  warehouses,
  skus,
  skuCategories,
  stock,
  customers,
  bills,
  billItems,
  payments,
} from "@/db/schema";
import { eq, and, sql, desc, asc, inArray, or, like } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "./auth";
import type { InventoryImportRow } from "./parse-inventory-xlsx";
import { formatSizeRange, indiaToday, isShopLocation, LOW_STOCK_BELOW, WAREHOUSE_KIND_GODOWN, WAREHOUSE_KIND_SHOP } from "./constants";
import { availableClaim, billCreditNote, creditChangeFromBill, displayedCustomerCredit, isBillCreditSettlement, remainingBillCredit, remainingCreditForCustomer, settledAgainstBill } from "./bill-credit";

// ── Warehouses ──────────────────────────────────────────

export async function getWarehouses() {
  await requireAdmin();
  return db.select().from(warehouses).orderBy(asc(warehouses.id));
}

export async function addWarehouse(name: string) {
  await requireAdmin();
  const [wh] = await db.insert(warehouses).values({ name, kind: WAREHOUSE_KIND_GODOWN }).returning();
  revalidatePath("/");
  return wh;
}

export async function renameWarehouse(id: number, name: string) {
  await requireAdmin();
  await db.update(warehouses).set({ name }).where(eq(warehouses.id, id));
  revalidatePath("/");
}

export async function deleteWarehouse(id: number) {
  await requireAdmin();
  const all = await db.select().from(warehouses);
  const target = all.find((w) => w.id === id);
  if (!target) throw new Error("Warehouse not found.");
  if (isShopLocation(target)) {
    throw new Error("Shop cannot be deleted.");
  }
  const remainingGodowns = all.filter((w) => w.id !== id && !isShopLocation(w));
  if (remainingGodowns.length < 1) {
    throw new Error("Keep at least one godown.");
  }
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(bills)
        .set({ warehouseId: null })
        .where(eq(bills.warehouseId, id));
      await tx.delete(stock).where(eq(stock.warehouseId, id));
      await tx.delete(warehouses).where(eq(warehouses.id, id));
    });
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "Could not delete warehouse.");
  }
  revalidatePath("/");
}

// ── SKUs & Inventory ────────────────────────────────────

export type SkuWithDetails = {
  id: number;
  name: string;
  brand: string;
  categories: {
    id: number;
    label: string;
    colour: string;
    remarks: string;
    pairsPerCarton: number;
    prices: { A: number; B: number; C: number; D: number };
  }[];
  stock: Record<number, Record<number, number>>; // warehouseId -> catId -> qty
};

export async function getSkusWithStock(): Promise<SkuWithDetails[]> {
  await requireAdmin();
  const allSkus = await db.select().from(skus).orderBy(asc(skus.id));
  const allCats = await db.select().from(skuCategories).orderBy(asc(skuCategories.id));
  const allStock = await db.select().from(stock);
  const allWarehouses = await db.select().from(warehouses);

  return allSkus.map((s) => {
    const cats = allCats.filter((c) => c.skuId === s.id);
    const stockMap: Record<number, Record<number, number>> = {};
    allWarehouses.forEach((w) => {
      stockMap[w.id] = {};
      cats.forEach((c) => {
        const row = allStock.find(
          (st) => st.skuCategoryId === c.id && st.warehouseId === w.id
        );
        if (row) stockMap[w.id][c.id] = row.qty;
      });
    });
    return {
      id: s.id,
      name: s.name,
      brand: s.brand,
      categories: cats.map((c) => ({
        id: c.id,
        label: c.label,
        colour: c.colour || "",
        remarks: c.remarks || "",
        pairsPerCarton: c.pairsPerCarton || 0,
        prices: { A: c.priceA, B: c.priceB, C: c.priceC, D: c.priceD },
      })),
      stock: stockMap,
    };
  });
}

export async function addSku(data: {
  name: string;
  brand: string;
  categories: {
    label: string;
    colour?: string;
    remarks?: string;
    pairsPerCarton?: number;
    priceA: number;
    priceB: number;
    priceC: number;
    priceD: number;
  }[];
  initialStock: Record<number, number[]>; // warehouseId -> qty per category index
  stockWarehouseIds?: number[];
}) {
  await requireAdmin();
  const name = data.name.trim();
  const brand = data.brand.trim();
  if (!name || !brand) throw new Error("SKU name and brand are required.");
  const categories = data.categories.filter((c) => c.label.trim());
  if (categories.length === 0) throw new Error("Add at least one size range.");

  await db.transaction(async (tx) => {
    const [sku] = await tx.insert(skus).values({ name, brand }).returning();
    const whList = await tx.select().from(warehouses);
    const targeted = new Set(
      (data.stockWarehouseIds && data.stockWarehouseIds.length > 0
        ? data.stockWarehouseIds
        : Object.keys(data.initialStock).map(Number)
      ).filter((id) => whList.some((w) => w.id === id))
    );

    for (let i = 0; i < categories.length; i++) {
      const cat = categories[i];
      const [inserted] = await tx
        .insert(skuCategories)
        .values({
          skuId: sku.id,
          label: formatSizeRange(cat.label),
          colour: cat.colour?.trim() || "",
          remarks: cat.remarks?.trim() || "",
          pairsPerCarton: cat.pairsPerCarton || 0,
          priceA: cat.priceA || 0,
          priceB: cat.priceB || 0,
          priceC: cat.priceC || 0,
          priceD: cat.priceD || 0,
        })
        .returning();

      const stockRows = whList
        .map((w) => ({
          skuCategoryId: inserted.id,
          warehouseId: w.id,
          qty: Math.max(0, Math.round(Number(data.initialStock[w.id]?.[i]) || 0)),
        }))
        .filter((r) => r.qty > 0 || targeted.has(r.warehouseId));
      if (stockRows.length > 0) {
        await tx.insert(stock).values(stockRows);
      }
    }
  });
  revalidatePath("/");
}

function normKey(s: string) {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

export async function importInventoryRows(
  warehouseId: number,
  rows: InventoryImportRow[]
) {
  await requireAdmin();
  const [wh] = await db.select().from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
  if (!wh) throw new Error("Warehouse not found.");

  const existingSkus = await db.select().from(skus);
  const existingCats = await db.select().from(skuCategories);
  const existingStock = await db.select().from(stock);

  let created = 0;
  let updated = 0;

  for (const row of rows) {
    const brand = row.brand.trim().replace(/\s+/g, " ");
    const name = row.name.trim().replace(/\s+/g, " ");
    if (!brand || !name) continue;
    const label = row.size.trim();
    const colour = row.colour.trim();
    const remarks = row.remarks.trim();
    const qty = Math.max(0, Math.round(Number(row.qty) || 0));
    const ppc = Number(row.pairsPerCarton) || 0;

    let sku = existingSkus.find(
      (s) => normKey(s.brand) === normKey(brand) && normKey(s.name) === normKey(name)
    );
    if (!sku) {
      const [inserted] = await db.insert(skus).values({ brand, name }).returning();
      sku = inserted;
      existingSkus.push(inserted);
    }

    let cat = existingCats.find(
      (c) =>
        c.skuId === sku!.id &&
        normKey(c.label) === normKey(label) &&
        normKey(c.colour || "") === normKey(colour) &&
        normKey(c.remarks || "") === normKey(remarks)
    );
    if (!cat) {
      const [inserted] = await db
        .insert(skuCategories)
        .values({
          skuId: sku.id,
          label,
          colour,
          remarks,
          pairsPerCarton: ppc,
          priceA: 0,
          priceB: 0,
          priceC: 0,
          priceD: 0,
        })
        .returning();
      cat = inserted;
      existingCats.push(inserted);
      const [insertedStock] = await db
        .insert(stock)
        .values({
          skuCategoryId: inserted.id,
          warehouseId,
          qty,
        })
        .returning();
      existingStock.push(insertedStock);
      created += 1;
    } else {
      await db
        .update(skuCategories)
        .set({ pairsPerCarton: ppc || cat.pairsPerCarton || 0 })
        .where(eq(skuCategories.id, cat.id));
      const st = existingStock.find(
        (s) => s.skuCategoryId === cat!.id && s.warehouseId === warehouseId
      );
      if (st) {
        await db
          .update(stock)
          .set({ qty })
          .where(and(eq(stock.skuCategoryId, cat.id), eq(stock.warehouseId, warehouseId)));
        st.qty = qty;
      } else {
        const [row] = await db
          .insert(stock)
          .values({ skuCategoryId: cat.id, warehouseId, qty })
          .returning();
        existingStock.push(row);
      }
      updated += 1;
    }
  }

  revalidatePath("/");
  return { created, updated };
}

export async function deleteBrandFolder(brand: string) {
  await requireAdmin();
  const folder = brand.trim() || "Unbranded";
  const allSkus = await db.select().from(skus);
  const ids = allSkus
    .filter((s) => (s.brand.trim() || "Unbranded") === folder)
    .map((s) => s.id);
  if (ids.length === 0) return { deleted: 0 };
  await db.transaction(async (tx) => {
    await unlinkThenDeleteSkus(ids, tx);
  });
  revalidatePath("/");
  return { deleted: ids.length };
}

async function unlinkThenDeleteSkus(
  ids: number[],
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
) {
  if (ids.length === 0) return;
  const cats = await tx
    .select({ id: skuCategories.id })
    .from(skuCategories)
    .where(inArray(skuCategories.skuId, ids));
  const catIds = cats.map((c) => c.id);
  if (catIds.length > 0) {
    await tx
      .update(billItems)
      .set({ skuCategoryId: null })
      .where(inArray(billItems.skuCategoryId, catIds));
  }
  await tx.delete(skus).where(inArray(skus.id, ids));
}

export async function removeSkuFromWarehouse(skuId: number, warehouseId: number) {
  await requireAdmin();
  const cats = await db
    .select({ id: skuCategories.id })
    .from(skuCategories)
    .where(eq(skuCategories.skuId, skuId));
  const catIds = cats.map((c) => c.id);
  if (catIds.length > 0) {
    await db
      .delete(stock)
      .where(and(inArray(stock.skuCategoryId, catIds), eq(stock.warehouseId, warehouseId)));
  }
  revalidatePath("/");
}

export async function removeBrandFromWarehouse(brand: string, warehouseId: number) {
  await requireAdmin();
  const folder = brand.trim() || "Unbranded";
  const allSkus = await db.select().from(skus);
  const ids = allSkus
    .filter((s) => (s.brand.trim() || "Unbranded") === folder)
    .map((s) => s.id);
  if (ids.length === 0) return { removed: 0 };
  const cats = await db
    .select({ id: skuCategories.id })
    .from(skuCategories)
    .where(inArray(skuCategories.skuId, ids));
  const catIds = cats.map((c) => c.id);
  if (catIds.length > 0) {
    await db
      .delete(stock)
      .where(and(inArray(stock.skuCategoryId, catIds), eq(stock.warehouseId, warehouseId)));
  }
  revalidatePath("/");
  return { removed: ids.length };
}

export async function deleteSku(skuId: number) {
  await requireAdmin();
  await db.transaction(async (tx) => {
    await unlinkThenDeleteSkus([skuId], tx);
  });
  revalidatePath("/");
}

export async function updateSkuDetails(data: {
  id: number;
  name: string;
  brand: string;
  categories: {
    id?: number;
    label: string;
    colour: string;
    remarks: string;
    pairsPerCarton?: number;
    priceA?: number;
    priceB?: number;
    priceC?: number;
    priceD?: number;
  }[];
}) {
  await requireAdmin();
  const name = data.name.trim();
  const brand = data.brand.trim();
  if (!name || !brand) throw new Error("Article name and company are required.");
  const incoming = data.categories.filter((c) => c.label.trim());
  if (incoming.length === 0) throw new Error("Keep at least one size range.");

  await db.transaction(async (tx) => {
    const [sku] = await tx.select().from(skus).where(eq(skus.id, data.id)).limit(1);
    if (!sku) throw new Error("Article not found.");
    await tx.update(skus).set({ name, brand }).where(eq(skus.id, data.id));

    const existing = await tx.select().from(skuCategories).where(eq(skuCategories.skuId, data.id));
    const keepIds = new Set(incoming.map((c) => c.id).filter((id): id is number => typeof id === "number"));
    const removed = existing.filter((c) => !keepIds.has(c.id));
    if (removed.length > 0) {
      const removedIds = removed.map((c) => c.id);
      await tx
        .update(billItems)
        .set({ skuCategoryId: null })
        .where(inArray(billItems.skuCategoryId, removedIds));
      await tx.delete(skuCategories).where(inArray(skuCategories.id, removedIds));
    }

    const remainingCats = await tx.select().from(skuCategories).where(eq(skuCategories.skuId, data.id));
    const remainingIds = remainingCats.map((c) => c.id);
    const presentWh = new Set<number>();
    if (remainingIds.length > 0) {
      const rows = await tx
        .select({ warehouseId: stock.warehouseId })
        .from(stock)
        .where(inArray(stock.skuCategoryId, remainingIds));
      for (const row of rows) presentWh.add(row.warehouseId);
    }

    for (const cat of incoming) {
      const payload = {
        label: formatSizeRange(cat.label),
        colour: cat.colour.trim(),
        remarks: cat.remarks.trim(),
        pairsPerCarton: cat.pairsPerCarton || 0,
        priceA: cat.priceA || 0,
        priceB: cat.priceB || 0,
        priceC: cat.priceC || 0,
        priceD: cat.priceD || 0,
      };
      if (cat.id && existing.some((c) => c.id === cat.id)) {
        await tx
          .update(skuCategories)
          .set(payload)
          .where(and(eq(skuCategories.id, cat.id), eq(skuCategories.skuId, data.id)));
      } else {
        const [inserted] = await tx
          .insert(skuCategories)
          .values({ skuId: data.id, ...payload })
          .returning();
        if (presentWh.size > 0) {
          await tx.insert(stock).values(
            [...presentWh].map((warehouseId) => ({
              skuCategoryId: inserted.id,
              warehouseId,
              qty: 0,
            }))
          );
        }
      }
    }
  });
  revalidatePath("/");
}

export async function transferStock(
  fromWarehouseId: number,
  toWarehouseId: number,
  moves: { skuCategoryId: number; qty: number }[]
) {
  await requireAdmin();
  if (fromWarehouseId === toWarehouseId) {
    throw new Error("Pick two different warehouses.");
  }
  const [fromWh] = await db.select().from(warehouses).where(eq(warehouses.id, fromWarehouseId)).limit(1);
  const [toWh] = await db.select().from(warehouses).where(eq(warehouses.id, toWarehouseId)).limit(1);
  if (!fromWh || !toWh) throw new Error("Warehouse not found.");

  await db.transaction(async (tx) => {
    for (const move of moves) {
      const qty = Math.max(0, Math.round(Number(move.qty) || 0));
      if (qty <= 0) continue;
      const [fromRow] = await tx
        .update(stock)
        .set({ qty: sql`${stock.qty} - ${qty}` })
        .where(
          and(
            eq(stock.skuCategoryId, move.skuCategoryId),
            eq(stock.warehouseId, fromWarehouseId),
            sql`${stock.qty} >= ${qty}`
          )
        )
        .returning();
      if (!fromRow) {
        throw new Error("Not enough pairs in the source warehouse.");
      }
      const [toRow] = await tx
        .select()
        .from(stock)
        .where(
          and(eq(stock.skuCategoryId, move.skuCategoryId), eq(stock.warehouseId, toWarehouseId))
        )
        .limit(1);
      if (toRow) {
        await tx
          .update(stock)
          .set({ qty: sql`${stock.qty} + ${qty}` })
          .where(eq(stock.id, toRow.id));
      } else {
        await tx.insert(stock).values({
          skuCategoryId: move.skuCategoryId,
          warehouseId: toWarehouseId,
          qty,
        });
      }
    }
  });
  revalidatePath("/");
}

export async function updateSkuPrices(
  prices: Record<number, { A: number; B: number; C: number; D: number; pairsPerCarton?: number }>
) {
  await requireAdmin();
  for (const [catIdStr, p] of Object.entries(prices)) {
    const catId = Number(catIdStr);
    await db
      .update(skuCategories)
      .set({
        priceA: p.A,
        priceB: p.B,
        priceC: p.C,
        priceD: p.D,
        ...(p.pairsPerCarton != null ? { pairsPerCarton: p.pairsPerCarton } : {}),
      })
      .where(eq(skuCategories.id, catId));
  }
  revalidatePath("/");
}

export async function updatePairsPerCarton(skuCategoryId: number, pairsPerCarton: number) {
  await requireAdmin();
  const ppc = Math.max(0, Number(pairsPerCarton) || 0);
  await db
    .update(skuCategories)
    .set({ pairsPerCarton: ppc })
    .where(eq(skuCategories.id, skuCategoryId));
  revalidatePath("/");
}

export async function adjustStock(
  skuCategoryId: number,
  warehouseId: number,
  newQty: number
) {
  await requireAdmin();
  const qty = Math.max(0, newQty);
  const [existing] = await db
    .select()
    .from(stock)
    .where(and(eq(stock.skuCategoryId, skuCategoryId), eq(stock.warehouseId, warehouseId)))
    .limit(1);
  if (existing) {
    await db.update(stock).set({ qty }).where(eq(stock.id, existing.id));
  } else if (qty > 0) {
    await db.insert(stock).values({ skuCategoryId, warehouseId, qty });
  }
  revalidatePath("/");
}

// ── Customers ───────────────────────────────────────────

async function syncCustomerCreditToOpenBills() {
  try {
    const allCustomers = await db.select().from(customers);
    const allBills = await db.select().from(bills);
    const allPayments = await db.select().from(payments);
    for (const c of allCustomers) {
      const remaining = remainingCreditForCustomer(c.id, allBills, allPayments);
      const next = displayedCustomerCredit(c.creditBalance, remaining);
      if (next !== c.creditBalance) {
        await db.update(customers).set({ creditBalance: next }).where(eq(customers.id, c.id));
      }
    }
  } catch {
    // Keep the home page usable if a ledger row is briefly inconsistent.
  }
}

export async function getCustomers() {
  await requireAdmin();
  await syncCustomerCreditToOpenBills();
  return db.select().from(customers).orderBy(asc(customers.id));
}

export async function addCustomer(name: string, type: string) {
  await requireAdmin();
  const [c] = await db
    .insert(customers)
    .values({ name, type, creditBalance: 0 })
    .returning();
  revalidatePath("/");
  return c;
}

export async function renameCustomer(customerId: number, name: string) {
  await requireAdmin();
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Enter a customer name.");
  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!customer) throw new Error("Customer not found.");
  await db.update(customers).set({ name: trimmed }).where(eq(customers.id, customerId));
  await db.update(bills).set({ customerName: trimmed }).where(eq(bills.customerId, customerId));
  revalidatePath("/");
}

export async function settleBillCredit(billId: number, amount: number, method: string) {
  await requireAdmin();
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Enter a valid payment amount.");
  }
  if (method !== "Cash" && method !== "Online") {
    throw new Error("Choose Cash or Online.");
  }

  await db.transaction(async (tx) => {
    const [bill] = await tx.select().from(bills).where(eq(bills.id, billId)).for("update").limit(1);
    if (!bill) throw new Error("Bill not found.");
    if (bill.status === "voided") throw new Error("Cannot collect credit on a voided bill.");

    const billPayments = await tx.select().from(payments).where(
      or(
        eq(payments.billId, billId),
        and(
          eq(payments.customerId, bill.customerId),
          or(
            eq(payments.note, `Bill ${bill.invoiceNo}`),
            like(payments.note, `Applied to Bill ${bill.invoiceNo}%`),
            eq(payments.note, billCreditNote(bill.invoiceNo))
          )
        )
      )
    );
    const remaining = remainingBillCredit(bill, billPayments);
    if (remaining <= 0) {
      throw new Error("This bill has no outstanding credit to settle.");
    }
    if (amount > remaining) {
      throw new Error(
        `Payment cannot exceed this bill's remaining credit of ₹${remaining.toLocaleString("en-IN")}.`
      );
    }

    await tx
      .update(customers)
      .set({
        creditBalance: sql`${customers.creditBalance} - ${amount}`,
      })
      .where(eq(customers.id, bill.customerId));

    await tx.insert(payments).values({
      customerId: bill.customerId,
      billId: bill.id,
      date: indiaToday(),
      amount,
      method,
      note: billCreditNote(bill.invoiceNo),
    });
  });
  revalidatePath("/");
}

export async function getPayments(customerId: number) {
  await requireAdmin();
  return db
    .select()
    .from(payments)
    .where(eq(payments.customerId, customerId))
    .orderBy(desc(payments.id));
}

export async function getAllPayments() {
  await requireAdmin();
  return db.select().from(payments).orderBy(desc(payments.id));
}

export async function deletePayment(paymentId: number) {
  await requireAdmin();
  const [payment] = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);

  if (!payment) {
    throw new Error("Payment not found.");
  }

  // Credit settlements reduce outstanding credit — restore it when deleted.
  if (isBillCreditSettlement(payment.note)) {
    await db
      .update(customers)
      .set({
        creditBalance: sql`${customers.creditBalance} + ${payment.amount}`,
      })
      .where(eq(customers.id, payment.customerId));
  }

  await db.delete(payments).where(eq(payments.id, paymentId));
  revalidatePath("/");
}

// ── Bills ───────────────────────────────────────────────

export type BillInput = {
  customerId: number;
  customerName: string;
  customerType: string;
  warehouseId: number;
  warehouseName: string;
  items: {
    skuCategoryId: number;
    warehouseId: number;
    warehouseName: string;
    skuName: string;
    brand: string;
    categoryLabel: string;
    qty: number;
    price: number;
    subtotal: number;
  }[];
  subtotal: number;
  discount: number;
  claim: number;
  claimRemark?: string;
  total: number;
  paidCash: number;
  paidOnline: number;
  balance: number;
};

export async function createBill(input: BillInput) {
  await requireAdmin();
  try {
    if (!input.items.length) return { ok: false as const, error: "Add at least one item." };

    const date = indiaToday();
    for (const item of input.items) {
      if (!Number.isInteger(item.qty) || item.qty < 1) {
        return { ok: false as const, error: "Each line needs a whole number of pairs." };
      }
      if (!Number.isFinite(item.price) || item.price < 0) {
        return { ok: false as const, error: "Each line needs a valid price." };
      }
      if (!item.warehouseId) {
        return { ok: false as const, error: "Pick a warehouse for each article on the bill." };
      }
    }
    if (input.claim < 0) return { ok: false as const, error: "Claim cannot be negative." };
    const maxClaim = Math.max(0, input.subtotal - input.discount);
    if (input.claim > maxClaim) {
      return { ok: false as const, error: "Claim cannot be more than the bill subtotal after discount." };
    }

    const bill = await db.transaction(async (tx) => {
    const [customer] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, input.customerId))
      .for("update")
      .limit(1);
    if (!customer) throw new Error("Customer not found.");
    const appliedToLedger = Math.min(Math.max(0, input.claim), availableClaim(customer.creditBalance));
    const creditDelta = creditChangeFromBill(input.balance, input.claim, customer.creditBalance);
    const claimRemark = (input.claimRemark || "").trim();

    const [inserted] = await tx
      .insert(bills)
      .values({
        invoiceNo: "pending",
        date,
        customerId: input.customerId,
        customerName: input.customerName,
        customerType: input.customerType,
        warehouseId: input.warehouseId,
        warehouseName: input.warehouseName,
        subtotal: Math.round(input.subtotal),
        discount: Math.round(input.discount),
        claim: Math.round(input.claim),
        claimRemark,
        creditDelta,
        total: Math.round(input.total),
        paidCash: Math.round(input.paidCash),
        paidOnline: Math.round(input.paidOnline),
        balance: Math.round(input.balance),
        status: "active",
        dispatchStatus: "pending",
      })
      .returning();

    const invoiceNo = `INV-${inserted.id}`;
    await tx.update(bills).set({ invoiceNo }).where(eq(bills.id, inserted.id));

    await tx.insert(billItems).values(
      input.items.map((it) => ({
        billId: inserted.id,
        skuCategoryId: it.skuCategoryId,
        warehouseId: it.warehouseId,
        warehouseName: it.warehouseName,
        skuName: it.skuName,
        brand: it.brand,
        categoryLabel: it.categoryLabel,
        qty: it.qty,
        price: it.price,
        subtotal: Math.round(it.subtotal),
      }))
    );

    for (const item of input.items) {
      const [row] = await tx
        .update(stock)
        .set({ qty: sql`${stock.qty} - ${item.qty}` })
        .where(
          and(
            eq(stock.skuCategoryId, item.skuCategoryId),
            eq(stock.warehouseId, item.warehouseId),
            sql`${stock.qty} >= ${item.qty}`
          )
        )
        .returning();
      if (!row) {
        throw new Error(`Not enough stock for ${item.brand} ${item.skuName} at ${item.warehouseName}.`);
      }
    }

    await tx
      .update(customers)
      .set({
        creditBalance: sql`${customers.creditBalance} + ${creditDelta}`,
      })
      .where(eq(customers.id, input.customerId));

    const paymentRows = [];
    if (input.paidCash > 0) {
      paymentRows.push({
        customerId: input.customerId,
        billId: inserted.id,
        date,
        amount: input.paidCash,
        method: "Cash",
        note: `Bill ${invoiceNo}`,
      });
    }
    if (input.paidOnline > 0) {
      paymentRows.push({
        customerId: input.customerId,
        billId: inserted.id,
        date,
        amount: input.paidOnline,
        method: "Online",
        note: `Bill ${invoiceNo}`,
      });
    }
    if (appliedToLedger > 0) {
      paymentRows.push({
        customerId: input.customerId,
        billId: inserted.id,
        date,
        amount: appliedToLedger,
        method: "Claim",
        note: claimRemark
          ? `Applied to Bill ${invoiceNo} · ${claimRemark}`
          : `Applied to Bill ${invoiceNo}`,
      });
    }
    if (paymentRows.length > 0) {
      await tx.insert(payments).values(paymentRows);
    }

    return { ...inserted, invoiceNo };
  });

    revalidatePath("/");
    return { ok: true as const, bill: { ...bill, items: input.items } };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not save the bill.";
    return { ok: false as const, error: message };
  }
}

export async function voidBill(billId: number) {
  await requireAdmin();
  await db.transaction(async (tx) => {
    const [bill] = await tx
      .select()
      .from(bills)
      .where(eq(bills.id, billId))
      .for("update")
      .limit(1);
    if (!bill) throw new Error("Bill not found.");
    if (bill.status === "voided") throw new Error("This bill is already voided.");

    const items = await tx.select().from(billItems).where(eq(billItems.billId, billId));
    for (const item of items) {
      const restoreWhId = item.warehouseId ?? bill.warehouseId;
      if (!item.skuCategoryId || !restoreWhId) continue;
      const [row] = await tx
        .select()
        .from(stock)
        .where(
          and(
            eq(stock.skuCategoryId, item.skuCategoryId),
            eq(stock.warehouseId, restoreWhId)
          )
        )
        .limit(1);
      if (row) {
        await tx
          .update(stock)
          .set({ qty: sql`${stock.qty} + ${item.qty}` })
          .where(eq(stock.id, row.id));
      }
    }

    const linkedPayments = await tx.select().from(payments).where(
      or(
        eq(payments.billId, billId),
        and(
          eq(payments.customerId, bill.customerId),
          or(
            eq(payments.note, `Bill ${bill.invoiceNo}`),
            like(payments.note, `Applied to Bill ${bill.invoiceNo}%`),
            eq(payments.note, billCreditNote(bill.invoiceNo))
          )
        )
      )
    );
    const settled = settledAgainstBill(bill, linkedPayments);

    await tx
      .update(customers)
      .set({
        creditBalance: sql`${customers.creditBalance} - ${bill.creditDelta ?? bill.balance + bill.claim} + ${settled}`,
      })
      .where(eq(customers.id, bill.customerId));

    const linkedIds = linkedPayments.map((p) => p.id);
    if (linkedIds.length > 0) {
      await tx.delete(payments).where(inArray(payments.id, linkedIds));
    }

    await tx.update(bills).set({ status: "voided" }).where(eq(bills.id, billId));
  });
  revalidatePath("/");
}

export async function dispatchBill(billId: number) {
  await requireAdmin();
  const [bill] = await db.select().from(bills).where(eq(bills.id, billId)).limit(1);
  if (!bill) throw new Error("Bill not found.");
  if (bill.status === "voided") throw new Error("Cannot dispatch a voided bill.");
  if (bill.dispatchStatus === "dispatched") throw new Error("This bill is already dispatched.");
  await db.update(bills).set({ dispatchStatus: "dispatched" }).where(eq(bills.id, billId));
  revalidatePath("/");
}

export async function getBills() {
  await requireAdmin();
  return db.select().from(bills).orderBy(desc(bills.id));
}

export async function getBillItems(billId: number) {
  await requireAdmin();
  return db.select().from(billItems).where(eq(billItems.billId, billId));
}

// ── Dashboard stats ─────────────────────────────────────

export async function getDashboardStats() {
  await requireAdmin();
  const allSkus = await db.select().from(skus);
  const allStock = await db.select().from(stock);
  const allCats = await db.select().from(skuCategories);
  const allCustomers = await db.select().from(customers);
  const allBills = await db.select().from(bills);
  const allWarehouses = await db.select().from(warehouses);

  const totalSkus = allSkus.length;
  const totalPairs = allStock.reduce((sum, s) => sum + s.qty, 0);

  // Inventory value at Type A prices
  const inventoryValue = allStock.reduce((sum, s) => {
    const cat = allCats.find((c) => c.id === s.skuCategoryId);
    return sum + s.qty * (cat?.priceA ?? 0);
  }, 0);

  const liveBills = allBills.filter((b) => b.status !== "voided");

  const allPayments = await db.select().from(payments);
  const outstandingCredit = allCustomers.reduce((sum, c) => {
    const remaining = remainingCreditForCustomer(c.id, liveBills, allPayments);
    return sum + Math.max(0, displayedCustomerCredit(c.creditBalance, remaining));
  }, 0);

  const revenueCollected = liveBills.reduce(
    (sum, b) => sum + b.paidCash + b.paidOnline,
    0
  );

  // Low stock items
  const lowStock: {
    skuId: number;
    warehouseId: number;
    sku: string;
    brand: string;
    warehouse: string;
    category: string;
    qty: number;
  }[] = [];

  allStock
    .filter((s) => s.qty < LOW_STOCK_BELOW)
    .forEach((s) => {
      const cat = allCats.find((c) => c.id === s.skuCategoryId);
      const sku = allSkus.find((sk) => sk.id === cat?.skuId);
      const wh = allWarehouses.find((w) => w.id === s.warehouseId);
      if (cat && sku && wh) {
        lowStock.push({
          skuId: sku.id,
          warehouseId: wh.id,
          sku: sku.name,
          brand: sku.brand,
          warehouse: wh.name,
          category: [cat.label, cat.colour].filter(Boolean).join(" · "),
          qty: s.qty,
        });
      }
    });

  lowStock.sort((a, b) => a.qty - b.qty);

  const warehouseStats = allWarehouses
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((w) => {
      const rows = allStock.filter((s) => s.warehouseId === w.id);
      const pairs = rows.reduce((n, s) => n + s.qty, 0);
      const skuIds = new Set<number>();
      for (const s of rows) {
        const cat = allCats.find((c) => c.id === s.skuCategoryId);
        if (cat) skuIds.add(cat.skuId);
      }
      return { id: w.id, name: w.name, kind: w.kind || WAREHOUSE_KIND_GODOWN, skuCount: skuIds.size, pairs };
    });

  const recentBills = allBills
    .sort((a, b) => b.id - a.id)
    .slice(0, 8);

  return {
    totalSkus,
    totalPairs,
    inventoryValue,
    outstandingCredit,
    revenueCollected,
    lowStock,
    recentBills,
    warehouseStats,
  };
}
