/**
 * Data the offline raw receipt needs but can only get from the server.
 *
 * Cached while online (see utils/pos_profile.ts) so the offline ESC/POS receipt
 * (offline_raw_print_template.ts) can print the same header and staff name as the
 * server-rendered raw print format.
 */

type AnyRecord = Record<string, any>;

export interface OfflineCompanyDetails {
	name?: string | null;
	company_name?: string | null;
	registration_details?: string | null;
	phone_no?: string | null;
	tax_id?: string | null;
}

/** Map of company name -> details, written by cacheOfflineCompanyDetails(). */
export const OFFLINE_COMPANY_STORAGE_KEY = "posa_offline_company_details";
/** Older single-company cache written by the client apps' translate_pos_label.js. */
export const LEGACY_COMPANY_STORAGE_KEY = "pos_offline_company_details";
/** Map of user id -> first_name. */
export const OFFLINE_USER_NAMES_STORAGE_KEY = "posa_offline_user_first_names";

function readJson(key: string): any {
	try {
		const raw = localStorage.getItem(key);
		return raw ? JSON.parse(raw) : null;
	} catch {
		return null;
	}
}

function writeJson(key: string, value: unknown) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch (error) {
		console.warn(`Failed to cache ${key}`, error);
	}
}

export function getOfflineCompanyDetails(company?: string | null): OfflineCompanyDetails | null {
	const byCompany = readJson(OFFLINE_COMPANY_STORAGE_KEY);
	if (company && byCompany && typeof byCompany === "object" && byCompany[company]) {
		return byCompany[company];
	}

	const legacy = readJson(LEGACY_COMPANY_STORAGE_KEY);
	if (legacy && typeof legacy === "object") {
		const legacyName = legacy.name || legacy.company_name;
		if (!company || !legacyName || legacyName === company) {
			return legacy;
		}
	}
	return null;
}

export function cacheOfflineCompanyDetails(details: OfflineCompanyDetails | null | undefined) {
	const name = details?.name || details?.company_name;
	if (!details || !name) return;
	const existing = readJson(OFFLINE_COMPANY_STORAGE_KEY);
	const byCompany: AnyRecord = existing && typeof existing === "object" ? existing : {};
	byCompany[name] = {
		name,
		registration_details: details.registration_details ?? null,
		phone_no: details.phone_no ?? null,
		tax_id: details.tax_id ?? null,
	};
	writeJson(OFFLINE_COMPANY_STORAGE_KEY, byCompany);
}

export function getOfflineUserFirstName(user?: string | null): string | null {
	if (!user) return null;
	const names = readJson(OFFLINE_USER_NAMES_STORAGE_KEY);
	const value = names && typeof names === "object" ? names[user] : null;
	return typeof value === "string" ? value : null;
}

export function cacheOfflineUserFirstNames(entries: Record<string, string | null | undefined>) {
	const existing = readJson(OFFLINE_USER_NAMES_STORAGE_KEY);
	const names: AnyRecord = existing && typeof existing === "object" ? existing : {};
	for (const [user, firstName] of Object.entries(entries || {})) {
		if (user) names[user] = firstName || "";
	}
	writeJson(OFFLINE_USER_NAMES_STORAGE_KEY, names);
}
