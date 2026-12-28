import { describe, expect, it } from "vitest";

import { useItemSearch } from "../src/posapp/composables/pos/items/useItemSearch";

describe("useItemSearch display filtering", () => {
	it("does not re-run text search when the source is already search-scoped", () => {
		const { filterAndPaginate } = useItemSearch();
		const alreadyScopedResults = [
			{
				item_code: "ITEM-001",
				item_name: "Server Matched Item",
				rate: 10,
			},
			{
				item_code: "ITEM-002",
				item_name: "Another Indexed Hit",
				rate: 12,
			},
		];

		const result = filterAndPaginate(alreadyScopedResults, {
			searchTerm: "alpha",
			searchAlreadyApplied: true,
			limit: 50,
		});

		expect(result.map((item) => item.item_code)).toEqual([
			"ITEM-001",
			"ITEM-002",
		]);
	});

	it("still applies display-only filters after search has already been applied", () => {
		const { filterAndPaginate } = useItemSearch();
		const alreadyScopedResults = [
			{
				item_code: "ITEM-001",
				item_name: "Server Matched Item",
				rate: 0,
			},
			{
				item_code: "ITEM-002",
				item_name: "Another Indexed Hit",
				rate: 12,
				variant_of: "ITEM-TEMPLATE",
			},
			{
				item_code: "ITEM-003",
				item_name: "Barcode Hit",
				rate: 15,
				item_barcode: [{ barcode: "ABC-003" }],
			},
		];

		const result = filterAndPaginate(alreadyScopedResults, {
			searchTerm: "alpha",
			searchAlreadyApplied: true,
			hideZeroRate: true,
			hideVariants: true,
			onlyBarcode: true,
			limit: 50,
		});

		expect(result.map((item) => item.item_code)).toEqual(["ITEM-003"]);
	});

	it("lists names starting with the text first, even when they are loaded last", () => {
		const { filterAndPaginate } = useItemSearch();
		const names = [
			"Finapark 50 mg Tablet",
			"Lonapam 1 mg Tablet",
			"Lonapam 2 mg Tablet",
			"Extra Napa 5 ml Drops",
			"Napa 100 ml IV Infusion",
			"Napa 100 ml Syrup",
		];
		const items = names.map((item_name, index) => ({
			item_code: `M${index}`,
			item_name,
		}));
		const search = (limit: number) =>
			filterAndPaginate(items, { searchTerm: "napa", limit }).map(
				(item) => item.item_name,
			);

		expect(search(50)).toEqual([
			"Napa 100 ml IV Infusion",
			"Napa 100 ml Syrup",
			"Extra Napa 5 ml Drops",
			"Finapark 50 mg Tablet",
			"Lonapam 1 mg Tablet",
			"Lonapam 2 mg Tablet",
		]);
		expect(search(2)).toEqual([
			"Napa 100 ml IV Infusion",
			"Napa 100 ml Syrup",
		]);
	});
});
