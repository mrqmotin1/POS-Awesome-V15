import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const { show } = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("../src/posapp/stores/toastStore", () => ({ useToastStore: () => ({ show }) }));

import { useItemAddition } from "../src/posapp/composables/pos/items/useItemAddition";
import { capToRemainingStock, shouldBlockSaleForStock } from "../src/posapp/utils/stock";
import { isVariantCardUnavailable } from "../src/posapp/utils/variantCard";

const kg = (stock: number, extra: Record<string, any> = {}) => ({
	item_code: "DATES",
	item_name: "Dates",
	uom: "Kg",
	stock_uom: "Kg",
	conversion_factor: 1,
	qty: 1,
	rate: 1000,
	price_list_rate: 1000,
	base_rate: 1000,
	base_price_list_rate: 1000,
	actual_qty: stock,
	_base_actual_qty: stock,
	is_stock_item: 1,
	has_batch_no: 0,
	has_serial_no: 0,
	item_uoms: [{ uom: "Kg", conversion_factor: 1 }],
	...extra,
});
const block = { posa_block_sale_beyond_available_qty: 1 };
const context = (extra: Record<string, any> = {}) => ({
	new_line: false,
	items: [] as any[],
	packed_items: [] as any[],
	expanded: [] as any[],
	pos_profile: { warehouse: "Main", currency: "BDT", ...block },
	stock_settings: { allow_negative_stock: 0 },
	isReturnInvoice: false,
	...extra,
});
const add = async (item: any, ctx: any, qty = 1) => {
	const api = useItemAddition();
	await api.prepareItemForCart(item, qty, ctx);
	return api.addItem(item, ctx);
};

describe("selling the last part of a weight item", () => {
	beforeEach(() => {
		(globalThis as any).__ = (text: string) => text;
		(globalThis as any).frappe = {
			call: vi.fn(async () => ({ message: [] })),
			datetime: { nowdate: () => "2026-12-29" },
		};
		setActivePinia(createPinia());
		show.mockClear();
	});

	it("adds what is left when less than 1 is in stock", async () => {
		const ctx = context();
		await add(kg(0.5), ctx);
		expect(ctx.items).toHaveLength(1);
		expect(ctx.items[0].qty).toBe(0.5);
	});

	it("tops the line up to the stock on a second tap, then refuses", async () => {
		const ctx = context();
		await add(kg(1.5), ctx);
		await add(kg(1.5), ctx);
		expect(ctx.items[0].qty).toBe(1.5);
		await add(kg(1.5), ctx);
		expect(ctx.items[0].qty).toBe(1.5);
	});

	it("leaves the catalogue item unchanged", async () => {
		const item = kg(0.5);
		await add(item, context());
		expect(item.qty).toBe(1);
	});

	it("still refuses an item with no stock", async () => {
		const ctx = context();
		await add(kg(0), ctx);
		expect(ctx.items).toHaveLength(0);
	});

	it("still refuses a typed or weighed quantity above the stock", async () => {
		const typed = context();
		await add(kg(0.5), typed, 0.8);
		expect(typed.items).toHaveLength(0);
		const weighed = context();
		await add(kg(0.5, { _barcode_qty: true }), weighed);
		expect(weighed.items).toHaveLength(0);
	});

	it("does not sell part of a box", async () => {
		const ctx = context();
		await add(kg(6, { uom: "Box", stock_uom: "Nos", conversion_factor: 12 }), ctx);
		expect(ctx.items).toHaveLength(0);
	});

	it("keeps 1 for returns, orders and shops that allow negative stock", () => {
		const base = { item: kg(0.5), requestedQty: 1, availableQty: 0.5, posProfile: block };
		expect(capToRemainingStock(base)).toBe(0.5);
		expect(capToRemainingStock({ ...base, isReturnInvoice: true })).toBe(1);
		expect(capToRemainingStock({ ...base, deferStockValidationToPayment: true })).toBe(1);
		expect(
			capToRemainingStock({ ...base, posProfile: {}, stockSettings: { allow_negative_stock: 1 } }),
		).toBe(1);
	});

	it("offers a variant with less than 1 in stock", () => {
		expect(isVariantCardUnavailable(kg(0.5) as any, block, {})).toBe(false);
		expect(isVariantCardUnavailable(kg(0) as any, block, {})).toBe(true);
	});

	it("ignores tiny decimal errors when everything left is sold", () => {
		const item = kg(0.3);
		expect(shouldBlockSaleForStock({ item, requestedQty: 0.1 + 0.2, posProfile: block })).toBe(false);
		expect(shouldBlockSaleForStock({ item, requestedQty: 0.301, posProfile: block })).toBe(true);
	});

	it("sells 2 kg as 1, 0.5, 0.2 and 0.3", () => {
		let stock = 2;
		for (const sold of [1, 0.5, 0.2, 0.3]) {
			expect(shouldBlockSaleForStock({ item: kg(stock), requestedQty: sold, posProfile: block })).toBe(false);
			stock = Number((stock - sold).toFixed(4));
		}
		expect(stock).toBe(0);
	});
});
