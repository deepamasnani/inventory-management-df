import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import {
  cartonCount,
  cartonParts,
  billSearchHaystack,
  customerSearchHaystack,
  formatCartons,
  formatCustomerLabel,
  formatSizeRange,
  indiaToday,
  pairsFromCartons,
  skuPresentInWarehouse,
  skuSearchHaystack,
  skuStockByWarehouse,
  skuTotalPairs,
  warehousesForInventoryMode,
} from "./constants";
import { parseInventoryWorkbook } from "./parse-inventory-xlsx";

test("6*9 and 6 × 9 become size range 6-9", () => {
  assert.equal(formatSizeRange("6*9"), "6-9");
  assert.equal(formatSizeRange("6 × 9"), "6-9");
  assert.equal(formatSizeRange(" 6*9 "), "6-9");
  assert.equal(formatSizeRange("10-13"), "10-13");
});

test("a single size stays a single size", () => {
  assert.equal(formatSizeRange("5"), "5");
  assert.equal(formatSizeRange("11"), "11");
  assert.equal(formatSizeRange(String(5)), "5");
});

test("cartons keep leftover pairs instead of rounding them away", () => {
  assert.equal(cartonCount(274, 72), 3.8);
  assert.deepEqual(cartonParts(144, 72), { full: 2, remainder: 0 });
  assert.deepEqual(cartonParts(150, 72), { full: 2, remainder: 6 });
  assert.deepEqual(cartonParts(274, 72), { full: 3, remainder: 58 });
  assert.equal(formatCartons(144, 72), "2");
  assert.equal(formatCartons(150, 72), "2 + 6");
  assert.equal(formatCartons(274, 72), "3 + 58");
  assert.equal(formatCartons(10, 0), "—");
  assert.equal(pairsFromCartons(2, 72), 144);
  assert.equal(pairsFromCartons(3.8, 72), 274);
});

test("a SKU with 0 pairs is still present in that godown", () => {
  const sku = {
    categories: [{ id: 1 }, { id: 2 }],
    stock: { 10: { 1: 0 } },
  };
  assert.equal(skuPresentInWarehouse(sku, 10), true);
  assert.equal(skuPresentInWarehouse(sku, 11), false);
});

test("overall stock sums every warehouse; breakdown lists only warehouses that have the SKU", () => {
  const sku = {
    categories: [{ id: 1 }, { id: 2 }],
    stock: { 10: { 1: 8, 2: 2 }, 20: { 1: 5 } },
  };
  const warehouses = [
    { id: 10, name: "Godown A" },
    { id: 20, name: "Shop", kind: "shop" },
    { id: 30, name: "Empty" },
  ];
  assert.equal(skuTotalPairs(sku), 15);
  const rows = skuStockByWarehouse(sku, warehouses);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pairs, 10);
  assert.equal(rows[1].pairs, 5);
});

test("remarks and colour are searchable", () => {
  const hay = skuSearchHaystack({
    brand: "Bata",
    name: "101",
    categories: [{ label: "6-9", colour: "Black", remarks: "HAWAI LOOSE" }],
  });
  assert.ok(hay.includes("hawai loose"));
  assert.ok(hay.includes("black"));
});

test("bill date is YYYY-MM-DD in India time", () => {
  assert.match(indiaToday(), /^\d{4}-\d{2}-\d{2}$/);
});

function workbook(rows: (string | number)[][]): ArrayBuffer {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Stock");
  const nodeBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength) as ArrayBuffer;
}

test("Excel import maps godown columns and 6*9", () => {
  const rows = parseInventoryWorkbook(
    workbook([
      ["Company", "Article", "Size", "Stocks", "Colour", "Remarks", "Pairs Per Carton"],
      ["Bata", "101", "6*9", 274, "Black", "HAWAI LOOSE", 72],
      ["", "", "", "", "", "", ""],
    ])
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brand, "Bata");
  assert.equal(rows[0].name, "101");
  assert.equal(rows[0].size, "6-9");
  assert.equal(rows[0].qty, 274);
  assert.equal(rows[0].colour, "Black");
  assert.equal(rows[0].remarks, "HAWAI LOOSE");
  assert.equal(rows[0].pairsPerCarton, 72);
});

test("Excel import ignores sheets without Company/Article/Size/Stocks", () => {
  const rows = parseInventoryWorkbook(workbook([["Foo", "Bar"], ["1", "2"]]));
  assert.equal(rows.length, 0);
});

test("Excel import treats ? as 0, keeps one size, and reads carton notes as carton count", () => {
  const rows = parseInventoryWorkbook(
    workbook([
      ["Company", "Article", "Size", "Stocks", "Colour", "Remarks", "Pairs Per Carton"],
      ["ZIPTRON", "CT", "15*19", "?", "MIX", "KIDS SHOE LOOSE", "?"],
      ["LAKHANI", "RUSTOM", 5, 120, "BLACK", "GENTS HAWAI BOX", 60],
      ["MIX", "SPORT SHOES MIX COMPANY", "11*5", 1008, "MIX", "SPORT SHOE BOX", "48( 21 CARTON)"],
      ["AJIO", "AS-3", "6*10", "25 PAIR", "BLUE", "GENTS SHOE BOX", 36],
      ["AJIO", "MIX", "SPORT SHOE GENTS", "72 PAIR", "MIX", "GENTS SHOE BOX", 36],
    ])
  );
  assert.equal(rows.length, 5);
  assert.equal(rows[0].qty, 0);
  assert.equal(rows[0].pairsPerCarton, 0);
  assert.equal(rows[1].size, "5");
  assert.equal(rows[1].qty, 120);
  assert.equal(rows[1].pairsPerCarton, 60);
  assert.equal(rows[2].qty, 1008);
  assert.equal(rows[2].pairsPerCarton, 21);
  assert.equal(rows[3].qty, 25);
  assert.equal(rows[3].size, "6-10");
  assert.equal(rows[4].qty, 72);
  assert.equal(rows[4].size, "SPORT SHOE GENTS");
});

test("shop inventory mode targets only the shop warehouse", () => {
  const list = [
    { id: 1, name: "CHAUDHARY", kind: "godown" },
    { id: 2, name: "SHOP", kind: "shop" },
    { id: 3, name: "AZAD", kind: "godown" },
  ];
  assert.deepEqual(
    warehousesForInventoryMode(list, "shop").map((w) => w.id),
    [2]
  );
  assert.deepEqual(
    warehousesForInventoryMode(list, "godown").map((w) => w.id),
    [1, 3]
  );
});

test("customer labels are Name- Type-X", () => {
  assert.equal(formatCustomerLabel("Jatin", "B"), "Jatin- Type-B");
  assert.equal(customerSearchHaystack({ name: "Jatin", type: "B" }).includes("jatin"), true);
});

test("bill search matches invoice number and numeric id", () => {
  const hay = billSearchHaystack({ id: 12, invoiceNo: "INV-12", customerName: "Jatin" });
  assert.equal(hay.includes("inv-12"), true);
  assert.equal(hay.includes("12"), true);
});

