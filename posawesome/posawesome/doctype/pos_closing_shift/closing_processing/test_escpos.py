import unittest
from unittest.mock import patch

import frappe

from posawesome.posawesome.doctype.pos_closing_shift.closing_processing import escpos


def closing_shift():
    return frappe._dict(
        payment_reconciliation=[
            frappe._dict(mode_of_payment="Cash", opening_amount=100, expected_amount=600),
            frappe._dict(mode_of_payment="bKash", opening_amount=0, expected_amount=250),
        ]
    )


class TestSalesSummary(unittest.TestCase):
    def test_lists_every_payment_method(self):
        with patch.object(escpos.frappe, "get_hooks", return_value=[]):
            summary = escpos.get_sales_summary(closing_shift())
        self.assertEqual([(row.label, row.amount) for row in summary.methods], [("Cash", 500), ("bKash", 250)])
        # Expected amounts can't tell credit from other payment methods.
        self.assertIsNone(summary.credit)

    def test_uses_the_hook(self):
        doc = closing_shift()
        with (
            patch.object(escpos.frappe, "get_hooks", return_value=["app.summary"]),
            patch.object(escpos.frappe, "get_attr", return_value=lambda shift: ("from hook", shift)),
        ):
            self.assertEqual(escpos.get_sales_summary(doc), ("from hook", doc))
