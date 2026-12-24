"""Render the "raw-sales-invoice" raw Jinja print format with stubbed frappe/doc objects.

Produces golden.json for tests/offlineRawPrintTemplate.spec.ts, which asserts that the
offline TypeScript port (src/offline_raw_print_template.ts) prints the same bytes.

Mirrors frappe.utils.jinja.get_jenv (SandboxedEnvironment + DebugUndefined, `abs`
global) and frappe.www.printview (jenv.from_string(raw_commands).render(args)).
Time fields are passed as datetime.timedelta, as Frappe loads them from MariaDB.

Regenerate after changing the print format or fixtures.json (from frappe-bench/):
  env/bin/python -c "import json; print(json.load(open('apps/mondayposhyper/mondayposhyper/mondayposhyper/print_format/raw_sales_invoice/raw_sales_invoice.json'))['raw_commands'], end='')" > /tmp/raw.jinja
  env/bin/python -I apps/posawesome/frontend/tests/fixtures/offlineRawPrint/render_golden.py \
    /tmp/raw.jinja apps/posawesome/frontend/tests/fixtures/offlineRawPrint/fixtures.json \
    apps/posawesome/frontend/tests/fixtures/offlineRawPrint/golden.json
"""

import json
import sys
from datetime import timedelta

from jinja2 import DebugUndefined
from jinja2.sandbox import SandboxedEnvironment


class Doc:
	def __init__(self, data):
		object.__setattr__(self, "_d", {k: wrap(v) for k, v in data.items()})

	def __getattr__(self, key):
		return self._d.get(key)

	def __getitem__(self, key):
		return self._d[key]

	def get(self, key, default=None):
		value = self._d.get(key)
		return default if value is None else value

	def get_formatted(self, fieldname):
		value = self._d.get(fieldname)
		if not value:
			return ""
		y, m, d = str(value).split("-")
		return f"{d}-{m}-{y}"


class RefName(str):
	"""Stands in for the offline reference: doc.name.split('-')[-1] -> whole ref."""

	def split(self, *args, **kwargs):
		return [str(self)]


def to_timedelta(value):
	"""Frappe loads Time fields from MariaDB as datetime.timedelta."""
	hms, _, frac = str(value).partition(".")
	h, m, s = (int(p) for p in hms.split(":"))
	us = int((frac + "000000")[:6]) if frac else 0
	return timedelta(hours=h, minutes=m, seconds=s, microseconds=us)


def wrap(value):
	if isinstance(value, dict):
		return Doc(value)
	if isinstance(value, list):
		return [wrap(v) for v in value]
	return value


class Frappe:
	def __init__(self, company, users, items):
		self._company = company
		self._users = users
		self._items = {i["item_code"]: i for i in items}
		self.db = self

	def get_doc(self, doctype, name):
		assert doctype == "Company"
		return Doc(self._company)

	def get_value(self, doctype, filters, fieldname):
		if doctype == "User":
			return self._users.get(filters)
		if doctype == "Item Price":
			return self._items[filters["item_code"]].get("price_list_rate")
		raise AssertionError(doctype)

	def get_all(self, doctype, filters=None, fields=None, limit=None):
		assert doctype == "Item Barcode"
		rows = self._items[filters["parent"]].get("item_barcode") or []
		return rows[:limit] if limit else rows


def main():
	template_path, fixtures_path, out_path = sys.argv[1:4]
	with open(template_path, encoding="utf-8") as f:
		source = f.read()
	with open(fixtures_path, encoding="utf-8") as f:
		fixtures = json.load(f)

	env = SandboxedEnvironment(undefined=DebugUndefined)
	env.globals["abs"] = abs
	template = env.from_string(source)

	out = {}
	for case_name, case in fixtures["cases"].items():
		# server_fields: values the server computes on save (absent from an offline doc).
		data = {**case["doc"], **case.get("server_fields", {})}
		if data.get("posting_time"):
			data["posting_time"] = to_timedelta(data["posting_time"])
		if not data.get("name"):
			data["name"] = RefName("OFFLINE-" + data["posa_client_request_id"][-8:])
		doc = Doc(data)
		frappe = Frappe(fixtures[case["company_key"]], fixtures["users"], case["doc"]["items"])
		out[case_name] = template.render({"doc": doc, "frappe": frappe})

	with open(out_path, "w", encoding="utf-8") as f:
		json.dump(out, f, ensure_ascii=True, indent="\t")
		f.write("\n")
	for name, text in out.items():
		print(f"===== {name} =====")
		print(repr(text))


if __name__ == "__main__":
	main()
