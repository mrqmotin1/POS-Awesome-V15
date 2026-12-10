import frappe
from frappe import _
from frappe.utils import cint, flt, json
from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.utils import get_base_value
from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.data import (
    get_pos_invoices,
    get_payments_entries,
)
from posawesome.posawesome.doctype.pos_closing_shift.closing_processing.invoices import (
    submit_printed_invoices,
)


def build_pos_payment_reference(payment_entry):
    party_type = payment_entry.get("party_type")
    party = payment_entry.get("party")
    row = frappe._dict(
        {
            "payment_entry": payment_entry.name,
            "mode_of_payment": payment_entry.mode_of_payment,
            "paid_amount": payment_entry.paid_amount,
            "posting_date": payment_entry.posting_date,
            "party_type": party_type,
            "party": party,
        }
    )

    if party_type == "Customer":
        row.customer = party

    return row


def _get_payment_entry_party(payment_entry):
    if not payment_entry:
        return {}

    return (
        frappe.db.get_value(
            "Payment Entry",
            payment_entry,
            ["party_type", "party"],
            as_dict=True,
        )
        or {}
    )


def _is_legacy_customer_required():
    customer_field = frappe.get_meta("POS Payment Entry Reference").get_field("customer")
    return bool(customer_field and customer_field.reqd)


def normalize_pos_payment_references(closing_shift_doc):
    has_non_customer_payment = False

    for row in closing_shift_doc.get("pos_payments", []):
        party_type = row.get("party_type")
        party = row.get("party")

        if row.get("payment_entry") and (not party_type or not party):
            payment_party = _get_payment_entry_party(row.get("payment_entry"))
            party_type = party_type or payment_party.get("party_type")
            party = party or payment_party.get("party")
            row.party_type = party_type
            row.party = party

        if party_type == "Customer":
            if party and not row.get("customer"):
                row.customer = party
            continue

        has_non_customer_payment = True
        if row.get("customer"):
            row.customer = None

    if has_non_customer_payment and _is_legacy_customer_required():
        closing_shift_doc.flags.ignore_mandatory = True


# Blind closing (our fork, Dec 2026): with the POS Profile switch "Blind Closing"
# (fieldname hide_expected_amount) on, whoever closes the shift types what they
# counted. The browser gets no opening, expected or sales figures at all, and on
# submit the server works the figures out again itself. Nobody is exempt (operator,
# 10 Dec 2026: shop cashiers often hold Sales Manager); the full closing is read in Desk.
def is_blind_closing(pos_profile):
    """True when shifts on this POS Profile are closed blind."""
    if not pos_profile:
        return False
    return bool(cint(frappe.get_cached_value("POS Profile", pos_profile, "hide_expected_amount")))


def _opening_shift_profile(opening_shift_name, fallback=None):
    """The POS Profile stored on the opening shift, never the one the browser sent."""
    if opening_shift_name:
        stored = frappe.db.get_value("POS Opening Shift", opening_shift_name, "pos_profile")
        if isinstance(stored, str) and stored:
            return stored
    return fallback


def _invoice_doctype(pos_profile):
    use_pos_invoice = frappe.db.get_value(
        "POS Profile",
        pos_profile,
        "create_pos_invoice_instead_of_sales_invoice",
    )
    return "POS Invoice" if use_pos_invoice else "Sales Invoice"


def _add_profile_payment_methods(payments, pos_profile, company_currency):
    """Return the rows with every payment method of the POS Profile listed, so a
    row appearing never tells a blind cashier that a method was used."""
    rows = list(payments or [])
    seen = {(row.mode_of_payment, row.get("currency") or company_currency) for row in rows}
    profile_methods = frappe.get_all(
        "POS Payment Method",
        filters={"parent": pos_profile, "parenttype": "POS Profile"},
        fields=["mode_of_payment"],
        order_by="idx asc",
    )
    for method in profile_methods or []:
        mode = method.get("mode_of_payment")
        if not mode or (mode, company_currency) in seen:
            continue
        seen.add((mode, company_currency))
        rows.append(
            frappe._dict(
                {
                    "mode_of_payment": mode,
                    "currency": company_currency,
                    "opening_amount": 0,
                    "opening_amount_in_currency": 0,
                    "expected_amount": 0,
                    "expected_amount_in_currency": 0,
                }
            )
        )
    return rows


def _not_counted_modes():
    """Payment methods ticked "Not counted at closing" on Mode of Payment (e.g. Customer
    Credit): not money in the drawer, so a blind cashier does not count them."""
    if not frappe.db.has_column("Mode of Payment", "posa_not_counted_at_closing"):
        return set()
    return set(
        frappe.get_all(
            "Mode of Payment",
            filters={"posa_not_counted_at_closing": 1},
            pluck="name",
        )
        or []
    )


def _blind_closing_view(closing_shift, payments, company_currency, pos_profile):
    """What a blind cashier's browser receives: the payment methods to count, nothing else."""
    not_counted = _not_counted_modes()
    rows = [
        row
        for row in _add_profile_payment_methods(payments, pos_profile, company_currency)
        if row.mode_of_payment not in not_counted
    ]
    return {
        "doctype": "POS Closing Shift",
        "blind_closing": 1,
        "pos_opening_shift": closing_shift.pos_opening_shift,
        "period_start_date": closing_shift.period_start_date,
        "period_end_date": closing_shift.period_end_date,
        "pos_profile": pos_profile,
        "user": closing_shift.user,
        "company": closing_shift.company,
        "grand_total": 0,
        "net_total": 0,
        "total_quantity": 0,
        "pos_transactions": [],
        "taxes": [],
        "pos_payments": [],
        "payment_reconciliation": [
            {
                "mode_of_payment": row.mode_of_payment,
                "currency": row.get("currency") or company_currency,
                "opening_amount": 0,
                "opening_amount_in_currency": 0,
                "expected_amount": 0,
                "expected_amount_in_currency": 0,
                "closing_amount": None,
                "closing_amount_in_currency": None,
            }
            for row in rows
        ],
    }


@frappe.whitelist()
def make_closing_shift_from_opening(opening_shift):
    opening_shift = json.loads(opening_shift)
    pos_profile = _opening_shift_profile(opening_shift.get("name"), opening_shift.get("pos_profile"))
    doctype = _invoice_doctype(opening_shift.get("pos_profile"))
    skipped_printed_invoices = submit_printed_invoices(opening_shift.get("name"), doctype)
    closing_shift, payments, company_currency = _build_closing_shift(opening_shift, doctype)

    if is_blind_closing(pos_profile):
        return {
            "closing_shift": _blind_closing_view(closing_shift, payments, company_currency, pos_profile),
            "skipped_printed_invoices": skipped_printed_invoices,
        }

    return {
        "closing_shift": closing_shift,
        "skipped_printed_invoices": skipped_printed_invoices,
    }


def _build_closing_shift(opening_shift, doctype):
    """Build the closing (rows, totals, invoices) for an opening shift dict."""
    closing_shift = frappe.new_doc("POS Closing Shift")
    closing_shift.pos_opening_shift = opening_shift.get("name")
    closing_shift.period_start_date = opening_shift.get("period_start_date")
    closing_shift.period_end_date = frappe.utils.get_datetime()
    closing_shift.pos_profile = opening_shift.get("pos_profile")
    closing_shift.user = opening_shift.get("user")
    closing_shift.company = opening_shift.get("company")
    closing_shift.grand_total = 0
    closing_shift.net_total = 0
    closing_shift.total_quantity = 0

    company_currency = frappe.get_cached_value("Company", closing_shift.company, "default_currency")
    cash_mode_of_payment = (
        frappe.get_value(
            "POS Profile",
            opening_shift.get("pos_profile"),
            "posa_cash_mode_of_payment",
        )
        or "Cash"
    )

    invoices = get_pos_invoices(opening_shift.get("name"), doctype, submit_printed=0)

    pos_transactions = []
    taxes = []
    payments = []
    pos_payments_table = []

    def find_payment(mode_of_payment, currency):
        return next(
            (
                row
                for row in payments
                if row.mode_of_payment == mode_of_payment
                and (row.get("currency") or company_currency) == (currency or company_currency)
            ),
            None,
        )

    def add_payment_amount(mode_of_payment, currency, original_amount, base_amount):
        row = find_payment(mode_of_payment, currency)
        if not row:
            row = frappe._dict(
                {
                    "mode_of_payment": mode_of_payment,
                    "currency": currency or company_currency,
                    "opening_amount": 0,
                    "opening_amount_in_currency": 0,
                    "expected_amount": 0,
                    "expected_amount_in_currency": 0,
                }
            )
            payments.append(row)
        row.expected_amount += flt(base_amount)
        row.expected_amount_in_currency += flt(original_amount)
        return row

    for detail in opening_shift.get("balance_details"):
        detail_currency = detail.get("currency") or company_currency
        payments.append(
            frappe._dict(
                {
                    "mode_of_payment": detail.get("mode_of_payment"),
                    "opening_amount": detail.get("amount") or 0,
                    "expected_amount": detail.get("amount") or 0,
                    "currency": detail_currency,
                    "opening_amount_in_currency": detail.get("amount") or 0,
                    "expected_amount_in_currency": detail.get("amount") or 0,
                }
            )
        )

    invoice_field = "pos_invoice" if doctype == "POS Invoice" else "sales_invoice"

    for d in invoices:
        conversion_rate = d.get("conversion_rate")
        pos_transactions.append(
            frappe._dict(
                {
                    invoice_field: d.name,
                    "posting_date": d.posting_date,
                    "grand_total": get_base_value(d, "grand_total", "base_grand_total", conversion_rate),
                    "transaction_currency": d.get("currency") or company_currency,
                    "transaction_amount": flt(d.get("grand_total")),
                    "customer": d.customer,
                }
            )
        )
        base_grand_total = get_base_value(d, "grand_total", "base_grand_total", conversion_rate)
        base_net_total = get_base_value(d, "net_total", "base_net_total", conversion_rate)
        closing_shift.grand_total += base_grand_total
        closing_shift.net_total += base_net_total
        closing_shift.total_quantity += flt(d.total_qty)

        for t in d.taxes:
            existing_tax = [tx for tx in taxes if tx.account_head == t.account_head and tx.rate == t.rate]
            if existing_tax:
                existing_tax[0].amount += get_base_value(
                    t, "tax_amount", "base_tax_amount", d.get("conversion_rate")
                )
            else:
                taxes.append(
                    frappe._dict(
                        {
                            "account_head": t.account_head,
                            "rate": t.rate,
                            "amount": get_base_value(
                                t, "tax_amount", "base_tax_amount", d.get("conversion_rate")
                            ),
                        }
                    )
                )

        for p in d.payments:
            payment_currency = p.get("posa_payment_currency") or d.get("currency") or company_currency
            original_amount = p.get("posa_original_amount")
            if original_amount in (None, ""):
                original_amount = p.get("amount")
            add_payment_amount(
                p.mode_of_payment,
                payment_currency,
                original_amount,
                get_base_value(p, "amount", "base_amount", d.get("conversion_rate")),
            )

        # Change always leaves the cash drawer: deduct it once per invoice (outside the
        # payment-row loop above), never for returns (our fork, 7c03dc07).
        is_return = d.get("is_return")
        change_rows = d.get("posa_change_returns") or []
        if change_rows and not is_return:
            for change in change_rows:
                add_payment_amount(
                    cash_mode_of_payment,
                    change.get("currency") or d.get("currency"),
                    -abs(flt(change.get("original_amount"))),
                    -abs(flt(change.get("base_amount"))),
                )
        elif flt(d.get("change_amount")) and not is_return:
            add_payment_amount(
                cash_mode_of_payment,
                d.get("currency") or company_currency,
                -abs(flt(d.get("change_amount"))),
                -abs(get_base_value(d, "change_amount", "base_change_amount", d.get("conversion_rate"))),
            )

    pos_payments = get_payments_entries(opening_shift.get("name"))

    for py in pos_payments:
        pos_payments_table.append(build_pos_payment_reference(py))
        # Every change-return entry (Pay to Customer) is counted in full, and there
        # is deliberately no skip here. _create_change_payment_entries() creates one
        # only for the change NOT already recorded in the invoice's change_amount,
        # so it never overlaps the deduction made in the invoice loop above.
        #
        # Do not reintroduce a "is this a legacy full-change entry?" test based on
        # amounts: a residual entry equal to change_amount is indistinguishable from
        # a legacy one, and legacy entries reconciled against a source Receive entry
        # carry no invoice reference at all. Legacy entries are instead handled
        # operationally - close every open shift before deploying.
        multiplier = -1 if py.payment_type == "Pay" else 1
        signed_amount = multiplier * abs(get_base_value(py, "paid_amount", "base_paid_amount"))
        payment_currency = (
            py.get("paid_to_account_currency")
            if py.payment_type == "Receive"
            else py.get("paid_from_account_currency")
        ) or company_currency
        original_amount = (
            py.get("received_amount") if py.payment_type == "Receive" else py.get("paid_amount")
        )
        add_payment_amount(
            py.mode_of_payment,
            payment_currency,
            multiplier * abs(flt(original_amount)),
            signed_amount,
        )

    cash_movements = frappe.get_all(
        "POS Cash Movement",
        filters={"pos_opening_shift": opening_shift.get("name"), "docstatus": 1},
        fields=["amount"],
    )
    cash_movement_total = sum(flt(row.get("amount")) for row in cash_movements)
    if cash_movement_total:
        add_payment_amount(
            cash_mode_of_payment,
            company_currency,
            -cash_movement_total,
            -cash_movement_total,
        )

    closing_shift.set("pos_transactions", pos_transactions)
    closing_shift.set("payment_reconciliation", payments)
    closing_shift.set("taxes", taxes)
    closing_shift.set("pos_payments", pos_payments_table)

    return closing_shift, payments, company_currency


@frappe.whitelist()
def submit_closing_shift(closing_shift):
    closing_shift = json.loads(closing_shift)
    pos_profile = _opening_shift_profile(closing_shift.get("pos_opening_shift"))
    if is_blind_closing(pos_profile):
        closing_shift_doc = _blind_closing_doc(closing_shift, pos_profile)
    else:
        closing_shift_doc = frappe.get_doc(closing_shift)
    closing_shift_doc.flags.ignore_permissions = True
    normalize_pos_payment_references(closing_shift_doc)
    closing_shift_doc.save()
    closing_shift_doc.submit()
    return closing_shift_doc.name


def _blind_closing_doc(submitted, pos_profile):
    """Rebuild a blind closing on the server: opening, expected and totals from the
    database, only the counted amounts from the browser."""
    opening_name = submitted.get("pos_opening_shift")
    opening_shift = frappe.get_doc("POS Opening Shift", opening_name).as_dict()
    closing_shift, payments, company_currency = _build_closing_shift(
        opening_shift, _invoice_doctype(pos_profile)
    )
    rows = _add_profile_payment_methods(payments, pos_profile, company_currency)

    counted = {}
    for row in submitted.get("payment_reconciliation") or []:
        key = (row.get("mode_of_payment"), row.get("currency") or company_currency)
        counted[key] = row.get("closing_amount_in_currency")
        if counted[key] in (None, ""):
            counted[key] = row.get("closing_amount")

    not_counted = _not_counted_modes()
    for row in rows:
        key = (row.mode_of_payment, row.get("currency") or company_currency)
        if row.mode_of_payment in not_counted:
            # not in the drawer: recorded as counted = expected, so no false over/short
            row.closing_amount_in_currency = flt(row.get("expected_amount_in_currency"))
            row.closing_amount = flt(row.get("expected_amount"))
            continue
        value = counted.get(key)
        if value in (None, ""):
            frappe.throw(
                _("Enter the counted amount for {0} ({1}).").format(row.mode_of_payment, key[1]),
                title=_("Counted amount missing"),
            )
        row.closing_amount_in_currency = flt(value)
        row.closing_amount = flt(value)

    closing_shift.set("payment_reconciliation", rows)
    return closing_shift
