// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/offline/printContext", () => ({
	cacheOfflineCompanyDetails: vi.fn(),
	cacheOfflineUserFirstNames: vi.fn(),
}));

import {
	prepareOfflinePrinting,
	resetOfflinePrintingPreparation,
} from "../src/offline/prepareOfflinePrinting";
import { cacheOfflineCompanyDetails, cacheOfflineUserFirstNames } from "../src/offline/printContext";
import { createPinia, setActivePinia } from "pinia";
import { useUIStore } from "../src/posapp/stores/uiStore";

function setNavigatorOnline(value: boolean) {
	Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });
}

describe("prepareOfflinePrinting", () => {
	const profile = { name: "Counter - 2", posa_silent_print: 1 };
	let call: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetOfflinePrintingPreparation();
		delete (window as any).serverOnline;
		setNavigatorOnline(true);
		call = vi.fn(async () => ({
			message: { company: { name: "Grand Day" }, user_first_names: { "c@example.com": "Rahim" } },
		}));
		vi.stubGlobal("frappe", { call });
	});

	it("caches the company header and cashier names when the POS registers its profile", async () => {
		setActivePinia(createPinia());

		useUIStore().setRegisterData({ pos_profile: profile as any });
		await prepareOfflinePrinting(profile);

		expect(call).toHaveBeenCalledTimes(1);
		expect(call).toHaveBeenCalledWith(
			expect.objectContaining({
				method: "posawesome.posawesome.api.print_formats.get_offline_print_context",
				args: { pos_profile: "Counter - 2" },
			}),
		);
		expect(cacheOfflineCompanyDetails).toHaveBeenCalledWith({ name: "Grand Day" });
		expect(cacheOfflineUserFirstNames).toHaveBeenCalledWith({ "c@example.com": "Rahim" });
	});

	it("skips while offline and runs once back online", async () => {
		setNavigatorOnline(false);
		await prepareOfflinePrinting(profile);
		expect(call).not.toHaveBeenCalled();

		setNavigatorOnline(true);
		await prepareOfflinePrinting(profile);
		expect(call).toHaveBeenCalledTimes(1);
	});

	it("never throws when the server call fails", async () => {
		call.mockRejectedValueOnce(new Error("500"));

		await expect(prepareOfflinePrinting(profile)).resolves.toBeUndefined();
		expect(cacheOfflineCompanyDetails).not.toHaveBeenCalled();
	});
});
