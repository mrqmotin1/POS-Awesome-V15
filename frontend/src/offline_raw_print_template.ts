/**
 * Offline ESC/POS receipt renderer.
 *
 * Byte-for-byte TypeScript port of the "raw-sales-invoice" raw print format
 * (mondayposhyper/mondayposhyper/mondayposhyper/print_format/raw_sales_invoice).
 * Online, "Use QZ Tray for Silent Print" has the server render that Jinja template and
 * sends the result to QZ Tray. Offline there is no server, so this module produces the
 * same string in the browser and usePaymentPrinting sends it through the same QZ call.
 *
 * Keep it in sync with the Jinja: frontend/tests/offlineRawPrintTemplate.spec.ts compares
 * this output against strings rendered from the real template with Jinja.
 *
 * Deliberate offline-only differences (the server data is not reachable):
 * - Invoice No: an unsynced invoice has no name, so "OFFLINE-<last 8 of
 *   posa_client_request_id>" is printed instead (the same id is kept on the synced invoice).
 * - Price: the cart line's price_list_rate instead of the Item Price lookup.
 * - Company details and staff first names come from caches filled while online
 *   (offline/printContext.ts).
 * - custom_total_items_discount / total_qty / owner are computed the way the server does
 *   when the offline invoice does not carry them yet.
 */
import { enrichItemsWithBarcodes } from "./offline_print_template";
import { getOfflineCompanyDetails, getOfflineUserFirstName } from "./offline/printContext";

declare const frappe: any;

type AnyRecord = Record<string, any>;

// --- ESC/POS control codes (same values as the Jinja `set` block) ---
const ESC = "\x1B";
const GS = "\x1D";
const SMALL2 = "\x1B\x4D\x01";
const NORMAL = "\x1B\x4D\x30";
const INIT = ESC + "@";
const CENTER = ESC + "a" + "\x01";
const LEFT = ESC + "a" + "\x30";
const BOLD_ON = ESC + "E" + "\x01";
const BOLD_OFF = ESC + "E" + "\x30";
const CUT = GS + "V" + "\x41" + "\x03";
const LF = "\x0A";
const LINE = "------------------------------------------------";
const SIZE_DOUBLE_HEIGHT = "\x1D\x21\x10";
const SIZE_NORMAL = "\x1D\x21\x00";

const ITEM_ROW_WIDTHS = { sl: 2, name: 27, qty: 3, price: 12, amount: 12 };

// --- Python / Jinja semantics ---------------------------------------------------------

/** Python counts code points, not UTF-16 units. */
function pyLen(value: string) {
	return Array.from(value).length;
}

/** Python str() for values the template concatenates (None -> "None"). */
function pyStr(value: unknown): string {
	if (value === null || value === undefined) return "None";
	if (value === true) return "True";
	if (value === false) return "False";
	return String(value);
}

/** Python truthiness for the scalar values the template tests. */
function pyTruthy(value: unknown) {
	if (value === null || value === undefined || value === false || value === "") return false;
	if (typeof value === "number") return value !== 0;
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

/** Jinja `| float` (0.0 when conversion fails). */
function pyFloat(value: unknown): number {
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	if (value === null || value === undefined || value === "") return 0;
	const n = Number(typeof value === "string" ? value.trim() : value);
	return Number.isFinite(n) ? n : 0;
}

/** Jinja `| int` (truncates toward zero, 0 when conversion fails). */
function pyInt(value: unknown): number {
	return Math.trunc(pyFloat(value));
}

/** Python "{:<w}". */
function ljust(value: unknown, width: number) {
	const s = String(value);
	const n = pyLen(s);
	return n >= width ? s : s + " ".repeat(width - n);
}

/** Python "{:>w}". */
function rjust(value: unknown, width: number) {
	const s = String(value);
	const n = pyLen(s);
	return n >= width ? s : " ".repeat(width - n) + s;
}

/** Python "{:^w}" — the odd extra space goes on the right. */
function centerPad(value: unknown, width: number) {
	const s = String(value);
	const n = pyLen(s);
	if (n >= width) return s;
	const left = Math.floor((width - n) / 2);
	return " ".repeat(left) + s + " ".repeat(width - n - left);
}

function groupThousands(digits: string) {
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Python "{:,.2f}".format(x): correctly rounded, exact ties go to the even digit
 * (1.125 -> "1.12"), negative zero keeps its sign.
 */
export function pyMoney(value: unknown): string {
	const x = pyFloat(value);
	const negative = x < 0 || Object.is(x, -0);
	const a = Math.abs(x);

	let fixed: string;
	const eighths = a * 8;
	if (Number.isInteger(eighths) && eighths % 2 === 1 && a < 2 ** 49) {
		// Exact binary tie at the third decimal (x.xx5 where x = k/8): round half to even.
		const floorCents = Math.floor(a * 100);
		const cents = floorCents % 2 === 0 ? floorCents : floorCents + 1;
		fixed = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
	} else {
		fixed = a.toFixed(2);
	}

	const [intPart = "0", fracPart = "00"] = fixed.split(".");
	return `${negative ? "-" : ""}${groupThousands(intPart)}.${fracPart}`;
}

/** str(datetime.timedelta) — how Frappe hands a Time field to Jinja ("9:05:00.250000"). */
function timedeltaStr(value: unknown): string {
	if (value === null || value === undefined || value === "") return "None";
	const match = /^\s*(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?\s*$/.exec(String(value));
	if (!match) return String(value);
	const [, h = "0", m = "0", s = "0", frac] = match;
	const micro = frac ? Number((frac + "000000").slice(0, 6)) : 0;
	const base = `${Number(h)}:${m.padStart(2, "0")}:${s.padStart(2, "0")}`;
	return micro ? `${base}.${String(micro).padStart(6, "0")}` : base;
}

/** doc.get_formatted("posting_date") — system date format. */
function formatPostingDate(value: unknown): string {
	if (!value) return "";
	const raw = String(value);
	try {
		if (typeof frappe !== "undefined" && frappe?.datetime?.str_to_user) {
			const formatted = frappe.datetime.str_to_user(raw);
			if (formatted) return String(formatted);
		}
	} catch {
		// fall through to dd-mm-yyyy
	}
	const [year, month, day] = raw.split("-");
	return year && month && day ? `${day.slice(0, 2)}-${month}-${year}` : raw;
}

function sessionUser(): string | null {
	try {
		return typeof frappe !== "undefined" ? frappe?.session?.user || null : null;
	} catch {
		return null;
	}
}

function staffFirstName(doc: AnyRecord): string {
	const user = doc.posa_cashier || doc.owner || sessionUser();
	if (!user) return "";
	const cached = getOfflineUserFirstName(user);
	if (cached !== null) return cached;
	try {
		if (user === sessionUser() && typeof frappe !== "undefined") {
			return frappe?.boot?.user?.first_name || "";
		}
	} catch {
		// ignore
	}
	return "";
}

function invoiceNumber(doc: AnyRecord): string {
	if (pyTruthy(doc.name)) {
		return String(doc.name).split("-").pop() ?? "";
	}
	const requestId = String(doc.posa_client_request_id || "").trim();
	return requestId ? `OFFLINE-${requestId.slice(-8)}` : "OFFLINE-REF";
}

function displayItemName(item: AnyRecord): string {
	const name = String(item.item_name || "")
		.replace(/\r/g, "")
		.replace(/\n/g, " ")
		.trim();
	const chars = Array.from(name);
	return chars.length > 26 ? chars.slice(0, 24).join("") + ".." : name;
}

function itemBarcode(item: AnyRecord): string {
	if (pyTruthy(item.barcode)) return String(item.barcode);
	const rows = Array.isArray(item.item_barcode) ? item.item_barcode : [];
	const first = rows[0];
	if (first && pyTruthy(first.barcode)) return String(first.barcode);
	return "";
}

function itemRow(sl: unknown, name: unknown, qty: unknown, price: unknown, amount: unknown) {
	const w = ITEM_ROW_WIDTHS;
	return `${rjust(sl, w.sl)}    ${ljust(name, w.name)} ${rjust(qty, w.qty)} ${rjust(price, w.price)} ${rjust(amount, w.amount)}`;
}

function summaryRow(label: string, value: string) {
	return ljust(label, 25) + rjust(value, 22);
}

function sumPayments(payments: AnyRecord[], modes: string[]) {
	return payments
		.filter((row) => modes.includes(row?.mode_of_payment))
		.reduce((total, row) => total + pyFloat(row?.amount), 0);
}

/** Server: set_total_items_discount() in posawesome/api/invoice.py. */
function totalItemsDiscount(doc: AnyRecord) {
	const value = doc.custom_total_items_discount;
	if (value !== null && value !== undefined && value !== "") return value;
	return (doc.items || []).reduce(
		(total: number, item: AnyRecord) => total + pyFloat(item?.discount_amount) * pyFloat(item?.qty),
		0,
	);
}

function totalQty(doc: AnyRecord) {
	const value = doc.total_qty;
	if (value !== null && value !== undefined && value !== "") return value;
	return (doc.items || []).reduce((total: number, item: AnyRecord) => total + pyFloat(item?.qty), 0);
}

// --- Renderer -------------------------------------------------------------------------

export function buildOfflineInvoiceRaw(doc: AnyRecord): string {
	const company = getOfflineCompanyDetails(doc.company) || {};
	const items: AnyRecord[] = Array.isArray(doc.items) ? doc.items : [];
	const payments: AnyRecord[] = Array.isArray(doc.payments) ? doc.payments : [];
	let out = "";

	// Header
	out += INIT + CENTER;
	out += BOLD_ON + pyStr(company.name || doc.company) + BOLD_OFF + LF;
	if (pyTruthy(company.registration_details)) {
		out += String(company.registration_details).replace(/\n/g, " ") + LF;
	}
	out += "Tel:" + pyStr(company.phone_no) + LF;
	if (pyTruthy(company.tax_id)) {
		out += "TRN:" + pyStr(company.tax_id) + LF;
	}
	out += LINE + LF;
	out += BOLD_ON + centerPad("TAX INVOICE", 46) + BOLD_OFF + LF;
	out +=
		ljust("Date: " + formatPostingDate(doc.posting_date), 25) +
		" " +
		rjust("Time: " + Array.from(timedeltaStr(doc.posting_time)).slice(0, 8).join(""), 21) +
		LF;
	out +=
		ljust("Staff: " + staffFirstName(doc), 25) +
		" " +
		rjust("POS: " + (pyTruthy(doc.pos_profile) ? String(doc.pos_profile) : "POS ID"), 21) +
		LF;
	out += ljust("Invoice No: " + invoiceNumber(doc), 25) + " " + rjust("", 21) + LF;
	out += LINE + LF;

	// Item table
	out += BOLD_ON;
	out += `${ljust("SL", 2)} ${ljust(" Items", 20)} ${rjust("Qty", 4)} ${rjust("Price", 8)} ${rjust("Amount", 9)}`;
	out += BOLD_OFF + SMALL2 + LF;

	items.forEach((item, index) => {
		const priceListRate = pyTruthy(item.price_list_rate) ? item.price_list_rate : item.rate;
		const originalAmount = pyFloat(priceListRate) * pyFloat(item.qty);
		out += itemRow(index + 1, displayItemName(item), pyInt(item.qty), pyMoney(priceListRate), pyMoney(originalAmount));
		const barcode = itemBarcode(item);
		if (barcode) {
			out += itemRow("", "(" + barcode + ")", "", "", "") + LF;
		}
	});

	// Summary
	out += INIT + NORMAL + LEFT;
	out += LINE + LF;
	out += BOLD_ON + centerPad("INVOICE SUMMARY", 48) + BOLD_OFF + LF;

	const isReturn = pyTruthy(doc.is_return);
	const itemDiscount = Math.abs(pyFloat(totalItemsDiscount(doc) || 0));
	const invoiceDiscount = Math.abs(pyFloat(doc.discount_amount || 0));
	const totalDiscount = itemDiscount + invoiceDiscount;
	const grandTotal = pyFloat(doc.grand_total);
	const invoiceTotal = Math.abs(grandTotal) + Math.abs(totalDiscount);

	out += summaryRow("Invoice Total", (isReturn ? "-" : "") + pyMoney(invoiceTotal)) + LF;
	if (totalDiscount > 0) {
		out += summaryRow("Discount", (isReturn ? "" : "-") + pyMoney(totalDiscount)) + LF;
	}
	out += summaryRow("Total w/o VAT", pyMoney(doc.net_total)) + LF;
	out += summaryRow("VAT", pyMoney(doc.total_taxes_and_charges)) + LF;
	out += LINE + LF;
	out += BOLD_ON + summaryRow("Total | AED", pyMoney(grandTotal)) + BOLD_OFF + LF;

	const cash = sumPayments(payments, ["Cash"]);
	const card = sumPayments(payments, ["Card", "Credit Card"]);
	const customerCredit = sumPayments(payments, ["Customer Credit"]);
	if (cash > 0) out += summaryRow("Cash", pyMoney(cash)) + LF;
	if (card > 0) out += summaryRow("Card", pyMoney(card)) + LF;
	if (customerCredit > 0) out += summaryRow("Customer Credit", pyMoney(customerCredit)) + LF;

	const change = cash + card + customerCredit - grandTotal;
	if (change > 0) out += summaryRow("Change", pyMoney(change)) + LF;

	out += ljust("No. of Items - " + pyInt(Math.abs(pyFloat(totalQty(doc)))), 25) + LF;
	out += LINE + LF;

	// Footer
	out += CENTER;
	out += SMALL2 + "Exchange within 7 days with original bill and packing." + LF;
	out += SMALL2 + "No Cash Refunds. Exchange Only. No exchange on under garments." + LF;
	out += SIZE_DOUBLE_HEIGHT + BOLD_ON + "Thank you. Come again." + BOLD_OFF + LF;
	out += SIZE_NORMAL + LF + CUT;

	return out;
}

export default async function renderOfflineInvoiceRaw(invoice: AnyRecord): Promise<string> {
	if (!invoice) return "";
	// Clone so barcode enrichment and later Vue mutations never touch the live invoice.
	const doc = JSON.parse(JSON.stringify(invoice));
	await enrichItemsWithBarcodes(doc.items || []);
	return buildOfflineInvoiceRaw(doc);
}
