// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import fixturesJson from "./fixtures/offlineRawPrint/fixtures.json";
import goldenJson from "./fixtures/offlineRawPrint/golden.json";

vi.mock("../src/offline_print_template", () => ({
	enrichItemsWithBarcodes: vi.fn(async () => undefined),
}));

import renderOfflineInvoiceRaw, { pyMoney } from "../src/offline_raw_print_template";
import {
	OFFLINE_COMPANY_STORAGE_KEY,
	OFFLINE_USER_NAMES_STORAGE_KEY,
} from "../src/offline/printContext";

// fixtures.json + golden.json: golden.json is the real "raw-sales-invoice" Jinja rendered
// by fixtures/offlineRawPrint/render_golden.py (see its docstring to regenerate).
const fixtures: any = fixturesJson;
const golden: Record<string, string> = goldenJson;

const visible = (value: string) => JSON.stringify(value).replace(/\\n/g, "\\n\n");

describe("offline raw receipt matches the raw-sales-invoice print format", () => {
	beforeEach(() => {
		localStorage.clear();
		const companies: Record<string, unknown> = {};
		for (const key of ["company", "company_minimal"]) {
			companies[fixtures[key].name] = fixtures[key];
		}
		localStorage.setItem(OFFLINE_COMPANY_STORAGE_KEY, JSON.stringify(companies));
		localStorage.setItem(OFFLINE_USER_NAMES_STORAGE_KEY, JSON.stringify(fixtures.users));
		vi.stubGlobal("frappe", {
			session: { user: "cashier1@example.com" },
			datetime: {
				str_to_user: (value: string) => {
					const [y, m, d] = value.split("-");
					return `${d}-${m}-${y}`;
				},
			},
		});
	});

	for (const caseName of Object.keys(fixtures.cases)) {
		it(`renders ${caseName} byte for byte`, async () => {
			const output = await renderOfflineInvoiceRaw(fixtures.cases[caseName].doc);
			expect(visible(output)).toBe(visible(golden[caseName]));
		});
	}

	it("formats money like Python {:,.2f} including half-even ties", () => {
		expect(pyMoney(1.125)).toBe("1.12");
		expect(pyMoney(1.375)).toBe("1.38");
		expect(pyMoney(2.675)).toBe("2.67"); // binary value is below the tie
		expect(pyMoney(-0.001)).toBe("-0.00");
		expect(pyMoney(-0)).toBe("-0.00");
		expect(pyMoney(1234567.891)).toBe("1,234,567.89");
		expect(pyMoney(null)).toBe("0.00");
	});

	it("falls back to OFFLINE-REF without a name or request id", async () => {
		const doc = { ...fixtures.cases.offline_no_name_customer_credit.doc, posa_client_request_id: null };
		const output = await renderOfflineInvoiceRaw(doc);
		expect(output).toContain("Invoice No: OFFLINE-REF");
	});
});
