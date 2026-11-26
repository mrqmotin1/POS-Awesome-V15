/**
 * Online preparation for offline silent printing, run whenever the POS registers its
 * profile (uiStore.setRegisterData: startup, shift opening, profile change).
 *
 * Caches the company header and cashier first names for the offline raw receipt
 * (printContext).
 *
 * Runs at most once per profile per page load and never throws.
 */
import { cacheOfflineCompanyDetails, cacheOfflineUserFirstNames } from "./printContext";

declare const frappe: any;

const prepared = new Map<string, Promise<void>>();

function canReachServer() {
	if (typeof frappe === "undefined" || typeof frappe?.call !== "function") return false;
	if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
	return !(typeof window !== "undefined" && (window as any).serverOnline === false);
}

async function cachePrintContext(profileName: string) {
	try {
		const response = await frappe.call({
			method: "posawesome.posawesome.api.print_formats.get_offline_print_context",
			args: { pos_profile: profileName },
			silent: true,
		});
		const context = response?.message || {};
		cacheOfflineCompanyDetails(context.company);
		cacheOfflineUserFirstNames(context.user_first_names || {});
	} catch (error) {
		console.warn("Failed to cache offline print context", error);
	}
}

export function prepareOfflinePrinting(profile: any): Promise<void> {
	const profileName = profile?.name ? String(profile.name) : "";
	if (!profileName || !canReachServer()) return Promise.resolve();

	const existing = prepared.get(profileName);
	if (existing) return existing;

	const run = cachePrintContext(profileName);
	prepared.set(profileName, run);
	return run;
}

/** Test hook. */
export function resetOfflinePrintingPreparation() {
	prepared.clear();
}
