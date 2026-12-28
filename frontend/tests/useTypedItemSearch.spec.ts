import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";

import { useTypedItemSearch } from "../src/posapp/composables/pos/items/useTypedItemSearch";

describe("useTypedItemSearch", () => {
	const setup = (enabled = true) => {
		const searchText = ref("");
		const searchItems = vi.fn(async () => []);
		const { cleanup } = useTypedItemSearch({
			searchText,
			isEnabled: () => enabled,
			searchItems,
		});
		const type = async (value: string) => {
			searchText.value = value;
			await nextTick();
		};
		return { type, searchItems, cleanup };
	};

	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("searches once for the finished text", async () => {
		const { type, searchItems } = setup();
		for (const value of ["n", "na", "nap", "napa"]) await type(value);
		expect(searchItems).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(250);
		expect(searchItems.mock.calls).toEqual([
			["napa", { serverFallbackDelayMs: 0 }],
		]);
	});

	it("restores the normal list when the box is cleared after a search", async () => {
		const { type, searchItems } = setup();
		await type("napa");
		await vi.advanceTimersByTimeAsync(250);
		searchItems.mockClear();
		await type("");
		expect(searchItems.mock.calls).toEqual([["", undefined]]);
	});

	it("does not search for a scan that is cleared at once", async () => {
		const { type, searchItems } = setup();
		await type("8941100500123");
		await type("");
		await vi.advanceTimersByTimeAsync(1000);
		expect(searchItems).not.toHaveBeenCalled();
	});

	it("stays idle when disabled or cleaned up", async () => {
		const disabled = setup(false);
		await disabled.type("napa");
		const stopped = setup();
		await stopped.type("napa");
		stopped.cleanup();
		await vi.advanceTimersByTimeAsync(1000);
		expect(disabled.searchItems).not.toHaveBeenCalled();
		expect(stopped.searchItems).not.toHaveBeenCalled();
	});
});
