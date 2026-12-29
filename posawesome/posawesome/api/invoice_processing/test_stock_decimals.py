"""Decimal quantities in the server's stock check. Runs without a site."""

import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import patch

STOCK = {("DATES", "Main", ""): 0.3}


class AttrDict(dict):
    __getattr__ = dict.get
    __setattr__ = dict.__setitem__


def _module(name, **attributes):
    module = types.ModuleType(name)
    module.__dict__.update(attributes)
    return module


def _load():
    def flt(value, precision=None):
        value = float(value or 0)
        return value if precision is None else round(value, precision)

    db = types.SimpleNamespace(get_single_value=lambda *a: 0, get_value=lambda *a: 1)
    stubs = {
        "frappe": _module("frappe", _=lambda text: text, _dict=AttrDict, db=db),
        "frappe.utils": _module(
            "frappe.utils",
            cint=lambda v: int(v or 0),
            flt=flt,
            cstr=lambda v: "" if v is None else str(v),
            getdate=None,
            nowdate=None,
        ),
        "erpnext.stock.doctype.batch.batch": _module("batch", get_batch_qty=None),
        "posawesome.posawesome.api.items": _module(
            "items", get_bulk_stock_availability=lambda items: STOCK, get_stock_availability=None
        ),
        "posawesome.posawesome.api.invoice_processing.utils": _module("utils", _sanitize_item_name=None),
    }
    for name in list(stubs):
        parts = name.split(".")
        for i in range(1, len(parts)):
            stubs.setdefault(".".join(parts[:i]), _module(".".join(parts[:i]), __path__=[]))
    path = pathlib.Path(__file__).with_name("stock.py")
    spec = importlib.util.spec_from_file_location("stock_under_test", path)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, stubs):
        spec.loader.exec_module(module)
    return module


class TestStockDecimals(unittest.TestCase):
    def setUp(self):
        self.stock = _load()

    def errors(self, *quantities):
        rows = [
            {"item_code": "DATES", "warehouse": "Main", "qty": q, "stock_qty": q, "is_stock_item": 1}
            for q in quantities
        ]
        return self.stock._collect_stock_errors(rows, pos_profile="Counter-1")

    def test_two_lines_may_sell_everything_left(self):
        self.assertGreater(0.1 + 0.2, 0.3)
        self.assertEqual(self.errors(0.1, 0.2), [])

    def test_more_than_the_stock_is_still_refused(self):
        self.assertEqual(len(self.errors(0.1, 0.201)), 1)
        self.assertEqual(len(self.errors(1)), 1)


if __name__ == "__main__":
    unittest.main()
