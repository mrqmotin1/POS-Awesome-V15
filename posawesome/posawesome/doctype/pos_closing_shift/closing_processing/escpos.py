import frappe

# Raw ESC/POS receipt template for POS Closing Shift (80mm thermal roll).
# Control codes are emitted via Jinja string literals (\x1B = ESC, \x1D = GS),
# so the rendered output already contains real ESC/POS bytes.
CLOSING_RAW_TEMPLATE = r"""{%- set company = frappe.get_doc("Company", doc.company) -%}

{%- set ESC = "\x1B" -%}
{%- set GS = "\x1D" -%}

{%- set INIT = ESC + "\x40" -%}
{%- set CENTER = ESC + "\x61\x01" -%}
{%- set LEFT = ESC + "\x61\x00" -%}
{%- set BOLD_ON = ESC + "\x45\x01" -%}
{%- set BOLD_OFF = ESC + "\x45\x00" -%}
{%- set DOUBLE_ON = GS + "\x21\x11" -%}
{%- set DOUBLE_OFF = GS + "\x21\x00" -%}
{%- set CUT = GS + "\x56\x00" -%}
{%- set LF = "\x0A" -%}

{%- set LINE = "------------------------------------------" -%}

{%- set cash_sales = doc.payment_reconciliation
    | selectattr("mode_of_payment", "equalto", "Cash")
    | list -%}

{%- set opening_amount =
    ((cash_sales or []) | sum(attribute='opening_amount') | default(0.0))
-%}

{%- set total_bills = doc.pos_transactions | length -%}

{%- set total_cash =
    ((cash_sales or []) | sum(attribute='expected_amount') | default(0.0))
-%}

{%- set total_cash_count =
    ((cash_sales or []) | sum(attribute='closing_amount') | default(0.0))
-%}

{{ INIT }}{{ CENTER }}{{ BOLD_ON }}{{ company.name }}{{ BOLD_OFF }}{{ LF }}
{%- if company.registration_details -%}{{ company.registration_details.replace("\n", " ") }}{{ LF }}{%- endif -%}
Tel : {{ company.phone_no or "N/A" }}
TRN : {{ company.tax_id or "N/A" }}
{{ LEFT }}{{ LINE }}
Counter Closing Batch No: {{ doc.name.split('-')[-1] }}
{{ LINE }}
Counter      : {{ doc.pos_profile }}
User         : {{ doc.user }}
Closing Time : {{ frappe.utils.format_datetime(doc.period_end_date) }}
{{ BOLD_ON }}OPENING DETAILS{{ BOLD_OFF }}
{{ LINE }}
Time         : {{ frappe.utils.format_datetime(doc.period_start_date) }}
User         : {{ doc.user }}
Opening Balance  : {{ "%0.2f"|format(opening_amount) }}
{{ BOLD_ON }}SALES{{ BOLD_OFF }}
{{ LINE }}
{% for line in sales.methods -%}
{{ "%-17s"|format(line.label) }}: {{ "%0.2f"|format(line.amount) }}
{% endfor -%}
{% if sales.store_credit -%}
Exchange Credit  : {{ "%0.2f"|format(sales.store_credit) }}
{% endif -%}
{% if sales.credit is not none -%}
Credit Sales     : {{ "%0.2f"|format(sales.credit) }}
{% endif -%}
Total Sales      : {{ "%0.2f"|format(doc.grand_total) }}
Total Bills      : {{ total_bills }}
Average Bill     : {{ "%0.2f"|format(doc.grand_total / total_bills if total_bills else 0) }}
Total Items Qty  : {{ "%0.2f"|format(doc.total_quantity) }}
{{ BOLD_ON }}SALES RETURNS{{ BOLD_OFF }}
{{ LINE }}
Cash Returns     : {{ "%0.2f"|format(doc.cash_returns|abs) }}
A/c Returns      : {{ "%0.2f"|format(doc.card_returns|abs) }}
TOTAL RETURNS    : {{ "%0.2f"|format((doc.cash_returns + doc.card_returns)|abs) }}

{{ BOLD_ON }}NET CASH BALANCE{{ BOLD_OFF }}
{{ LINE }}
{% if sales.other_cash -%}
Other Cash In/Out: {{ "%0.2f"|format(sales.other_cash) }}
{% endif -%}
Net Cash Balance : {{ "%0.2f"|format(total_cash) }}
Cash Count       : {{ "%0.2f"|format(total_cash_count) }}
Over Cash        : {{ "%0.2f"|format(total_cash_count - total_cash) }}
{{ LF }}{{ LF }}{{ LF }}{{ LF }}{{ CUT }}"""


def get_sales_summary(doc):
    """Sales per payment method, from the app that provides the hook `pos_closing_sales_summary`.

    Returns `methods` (rows with label and amount), `store_credit`, `credit` and `other_cash`.
    Without such an app: the expected amounts of every payment method. Credit can't be told
    from those, so its line is left out.
    """
    hook = frappe.get_hooks("pos_closing_sales_summary")
    if hook:
        return frappe.get_attr(hook[-1])(doc)

    methods = {}
    for row in doc.payment_reconciliation:
        amount = (row.expected_amount or 0) - (row.opening_amount or 0)
        methods[row.mode_of_payment] = methods.get(row.mode_of_payment, 0) + amount
    return frappe._dict(
        methods=[frappe._dict(label=mode, amount=amount) for mode, amount in methods.items()],
        store_credit=0,
        credit=None,
        other_cash=0,
    )


@frappe.whitelist()
def get_closing_shift_escpos(name):
    """Render the raw ESC/POS receipt string for a POS Closing Shift."""
    doc = frappe.get_doc("POS Closing Shift", name)
    return frappe.render_template(CLOSING_RAW_TEMPLATE, {"doc": doc, "sales": get_sales_summary(doc)})
