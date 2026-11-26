// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const tables = vi.hoisted(() => ({
	rows: {} as Record<string, any[]>,
	failing: new Set<string>(),
}));

vi.mock("../src/offline/index", () => ({
	getPrintTemplate: vi.fn(() => ""),
	getTermsAndConditions: vi.fn(() => ""),
	memoryInitPromise: Promise.resolve(),
	checkDbHealth: vi.fn(async () => undefined),
	db: {
		isOpen: () => true,
		open: vi.fn(async () => undefined),
		table: (name: string) => ({
			where: (_field: string) => ({
				anyOf: (codes: string[]) => ({
					toArray: async () => {
						if (tables.failing.has(name)) throw new Error(`no table ${name}`);
						return (tables.rows[name] || []).filter((row) => codes.includes(row.item_code));
					},
				}),
			}),
		}),
	},
}));

import { enrichItemsWithBarcodes } from "../src/offline_print_template";

describe("enrichItemsWithBarcodes", () => {
	beforeEach(() => {
		tables.rows = {};
		tables.failing = new Set();
	});

	it("reads barcodes from the item catalog table", async () => {
		tables.rows.item_catalog_rows = [
			{ item_code: "SHIRT", item_barcode: [{ barcode: "6291000000011" }, { barcode: "6291000000028" }] },
		];
		const items = [{ item_code: "SHIRT", barcode: "" }];

		await enrichItemsWithBarcodes(items);

		expect((items[0] as any).item_barcode[0].barcode).toBe("6291000000011");
	});

	it("prefers a row with barcodes over one without and falls back to the legacy table", async () => {
		tables.rows.item_catalog_rows = [{ item_code: "SHIRT", item_barcode: [] }];
		tables.rows.items = [{ item_code: "SHIRT", item_barcode: [{ barcode: "LEGACY-1" }] }];
		const items: any[] = [{ item_code: "SHIRT" }];

		await enrichItemsWithBarcodes(items);

		expect(items[0].item_barcode[0].barcode).toBe("LEGACY-1");
	});

	it("keeps a scanned barcode and still works when one table is missing", async () => {
		tables.failing.add("item_catalog_rows");
		tables.rows.items = [
			{ item_code: "SHIRT", item_barcode: [{ barcode: "STORED" }] },
			{ item_code: "SOCKS", barcodes: ["DERIVED-9"] },
		];
		const items: any[] = [
			{ item_code: "SHIRT", barcode: "SCANNED" },
			{ item_code: "SOCKS" },
		];

		await enrichItemsWithBarcodes(items);

		expect(items[0].barcode).toBe("SCANNED");
		expect(items[0].item_barcode).toBeUndefined();
		expect(items[1].barcode).toBe("DERIVED-9");
	});
});
