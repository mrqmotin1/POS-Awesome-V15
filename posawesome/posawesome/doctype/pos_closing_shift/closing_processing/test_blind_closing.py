"""Blind closing (our fork, Dec 2026): a cashier on a POS Profile with "Blind Closing"
(hide_expected_amount) gets no figures and the server works them out on submit."""

import json
import unittest
from unittest.mock import MagicMock, patch

from posawesome.posawesome.doctype.pos_closing_shift.closing_processing import creation, overview

CREATION = "posawesome.posawesome.doctype.pos_closing_shift.closing_processing.creation"


class AttrDict(dict):
    def __getattr__(self, key):
        try:
            return self[key]
        except KeyError:
            raise AttributeError(key)

    def __setattr__(self, key, value):
        self[key] = value


class DummyClosingShift:
    def __init__(self):
        self.pos_opening_shift = None
        self.period_start_date = None
        self.period_end_date = None
        self.pos_profile = None
        self.user = None
        self.company = None
        self.grand_total = 0
        self.net_total = 0
        self.total_quantity = 0
        self.tables = {}

    def set(self, key, value):
        self.tables[key] = value


OPENING = {
    "name": "POS-OPEN-1",
    "period_start_date": "2026-12-10 09:00:00",
    "pos_profile": "Counter - 1",
    "user": "cashier@example.com",
    "company": "Spark",
    "balance_details": [{"mode_of_payment": "Cash", "amount": 1000}],
}

CARD_SALE = AttrDict(
    name="SINV-1",
    posting_date="2026-12-10",
    grand_total=49.97,
    base_grand_total=49.97,
    net_total=43.45,
    base_net_total=43.45,
    total_qty=1,
    currency="AED",
    conversion_rate=1,
    taxes=[],
    payments=[AttrDict(mode_of_payment="Card", amount=49.97, base_amount=49.97)],
    customer="Walk-in",
    is_return=0,
    change_amount=0,
)


def make_frappe(blind_switch=1, roles=("Sales User",), profile_methods=("Cash", "Card", "Tabby"), not_counted=()):
    """A frappe stand-in for creation.py with one card sale on a Cash float of 1,000."""
    f = MagicMock()

    def cached_value(doctype, name, field):
        if doctype == "Company":
            return "AED"
        if doctype == "POS Profile" and field == "hide_expected_amount":
            return blind_switch
        return None

    def db_value(doctype, name, field):
        if doctype == "POS Opening Shift" and field == "pos_profile":
            return "Counter - 1"
        return 0

    def get_all(doctype, **kwargs):
        if doctype == "POS Payment Method":
            return [AttrDict(mode_of_payment=m) for m in profile_methods]
        if doctype == "Mode of Payment":
            return list(not_counted)
        return []

    f.get_cached_value.side_effect = cached_value
    f.db.get_value.side_effect = db_value
    f.db.has_column.return_value = True
    f.get_value.return_value = "Cash"
    f.get_all.side_effect = get_all
    f.get_roles.return_value = list(roles)
    f.session.user = "cashier@example.com"
    f.utils.get_datetime.return_value = "2026-12-10 23:05:00"
    f.new_doc.side_effect = lambda doctype: DummyClosingShift()
    f._dict.side_effect = lambda d: AttrDict(d)
    f.get_doc.return_value.as_dict.return_value = dict(OPENING)

    def throw(message, title=None):
        raise ValueError(message)

    f.throw.side_effect = throw
    return f


@patch(f"{CREATION}.get_payments_entries", return_value=[])
@patch(f"{CREATION}.get_pos_invoices", return_value=[CARD_SALE])
@patch(f"{CREATION}.submit_printed_invoices", return_value=[])
class TestBlindClosing(unittest.TestCase):
    def test_switch_off_is_not_blind(self, *_):
        with patch(f"{CREATION}.frappe", make_frappe(blind_switch=0)):
            self.assertFalse(creation.is_blind_closing("Counter - 1"))

    def test_switch_on_is_blind_for_everyone(self, *_):
        for roles in (("Sales User",), ("Sales Manager", "Accounts Manager", "System Manager")):
            with patch(f"{CREATION}.frappe", make_frappe(roles=roles)):
                self.assertTrue(creation.is_blind_closing("Counter - 1"), roles)

    def test_blind_cashier_gets_no_figures(self, *_):
        with patch(f"{CREATION}.frappe", make_frappe()):
            result = creation.make_closing_shift_from_opening(json.dumps(OPENING))
        shift = result["closing_shift"]
        self.assertEqual(shift["blind_closing"], 1)
        self.assertEqual(shift["pos_profile"], "Counter - 1")
        self.assertEqual((shift["grand_total"], shift["net_total"], shift["total_quantity"]), (0, 0, 0))
        self.assertEqual((shift["pos_transactions"], shift["taxes"], shift["pos_payments"]), ([], [], []))
        rows = shift["payment_reconciliation"]
        # every profile method is listed, used or not (Tabby was never used)
        self.assertEqual([r["mode_of_payment"] for r in rows], ["Cash", "Card", "Tabby"])
        for row in rows:
            self.assertEqual(row["currency"], "AED")
            for field in ("opening_amount", "opening_amount_in_currency", "expected_amount", "expected_amount_in_currency"):
                self.assertEqual(row[field], 0, field)
            self.assertIsNone(row["closing_amount_in_currency"])
        self.assertNotIn("49.97", json.dumps(shift, default=str))
        self.assertNotIn("1000", json.dumps(shift, default=str))

    def test_switch_off_gets_the_full_closing(self, *_):
        with patch(f"{CREATION}.frappe", make_frappe(blind_switch=0)):
            result = creation.make_closing_shift_from_opening(json.dumps(OPENING))
        shift = result["closing_shift"]
        self.assertIsInstance(shift, DummyClosingShift)
        rows = {r.mode_of_payment: r for r in shift.tables["payment_reconciliation"]}
        self.assertEqual(rows["Cash"].expected_amount, 1000)
        self.assertAlmostEqual(rows["Card"].expected_amount, 49.97)

    def test_blind_submit_uses_server_figures_not_the_browsers(self, *_):
        submitted = {
            "pos_opening_shift": "POS-OPEN-1",
            "pos_profile": "Counter - 1",
            "grand_total": 999999,
            "payment_reconciliation": [
                {"mode_of_payment": "Cash", "currency": "AED", "closing_amount_in_currency": 980,
                 "expected_amount": 980, "expected_amount_in_currency": 980, "opening_amount": 0},
                {"mode_of_payment": "Card", "currency": "AED", "closing_amount_in_currency": "49.97",
                 "expected_amount": 49.97},
                {"mode_of_payment": "Tabby", "currency": "AED", "closing_amount_in_currency": 0},
            ],
        }
        with patch(f"{CREATION}.frappe", make_frappe()):
            doc = creation._blind_closing_doc(submitted, "Counter - 1")
        self.assertAlmostEqual(doc.grand_total, 49.97)
        rows = {r.mode_of_payment: r for r in doc.tables["payment_reconciliation"]}
        self.assertEqual(rows["Cash"].opening_amount, 1000)
        self.assertEqual(rows["Cash"].expected_amount, 1000)  # not the 980 the browser sent
        self.assertEqual(rows["Cash"].closing_amount_in_currency, 980)
        self.assertAlmostEqual(rows["Card"].expected_amount, 49.97)
        self.assertAlmostEqual(rows["Card"].closing_amount_in_currency, 49.97)
        self.assertEqual(rows["Tabby"].expected_amount, 0)
        self.assertEqual(rows["Tabby"].closing_amount_in_currency, 0)

    def test_blind_submit_treats_an_empty_box_as_zero(self, *_):
        submitted = {
            "pos_opening_shift": "POS-OPEN-1",
            "payment_reconciliation": [
                {"mode_of_payment": "Cash", "currency": "AED", "closing_amount_in_currency": 1000},
                {"mode_of_payment": "Card", "currency": "AED", "closing_amount_in_currency": None},
            ],
        }
        with patch(f"{CREATION}.frappe", make_frappe()):
            doc = creation._blind_closing_doc(submitted, "Counter - 1")
        rows = {r.mode_of_payment: r for r in doc.tables["payment_reconciliation"]}
        self.assertEqual(rows["Card"].closing_amount_in_currency, 0)
        self.assertAlmostEqual(rows["Card"].expected_amount, 49.97)  # shows as a 49.97 shortage
        self.assertEqual(rows["Tabby"].closing_amount_in_currency, 0)  # not sent at all

    def test_closing_vat_is_after_the_bill_discount(self, *_):
        sale = AttrDict(CARD_SALE, taxes=[AttrDict(account_head="VAT 5%", rate=5, tax_amount=2.86, base_tax_amount=2.86,
                                                   tax_amount_after_discount_amount=2.78,
                                                   base_tax_amount_after_discount_amount=2.78)])
        with patch(f"{CREATION}.get_pos_invoices", return_value=[sale]), patch(
            f"{CREATION}.frappe", make_frappe(blind_switch=0)
        ):
            shift = creation.make_closing_shift_from_opening(json.dumps(OPENING))["closing_shift"]
        self.assertEqual([round(t.amount, 2) for t in shift.tables["taxes"]], [2.78])

    def test_submit_routes_blind_closings_to_the_server_rebuild(self, *_):
        doc = MagicMock()
        with patch(f"{CREATION}.frappe", make_frappe()) as f, patch(
            f"{CREATION}._blind_closing_doc", return_value=doc
        ) as rebuild, patch(f"{CREATION}.normalize_pos_payment_references"):
            creation.submit_closing_shift(json.dumps({"pos_opening_shift": "POS-OPEN-1"}))
        rebuild.assert_called_once()
        doc.save.assert_called_once()
        doc.submit.assert_called_once()
        f.get_doc.assert_not_called()

    def test_submit_not_blind_is_unchanged(self, *_):
        with patch(f"{CREATION}.frappe", make_frappe(blind_switch=0)) as f, patch(
            f"{CREATION}._blind_closing_doc"
        ) as rebuild, patch(f"{CREATION}.normalize_pos_payment_references"):
            creation.submit_closing_shift(json.dumps({"pos_opening_shift": "POS-OPEN-1"}))
        rebuild.assert_not_called()
        f.get_doc.assert_called_once()

    def test_overview_is_empty_for_a_blind_cashier(self, *_):
        opening = MagicMock(doctype="POS Opening Shift", pos_profile="Counter - 1", company="Spark")
        opening.name = "POS-OPEN-1"
        with patch(f"{CREATION}.frappe", make_frappe()), patch.object(
            overview.frappe, "get_doc", return_value=opening
        ):
            self.assertEqual(overview.get_closing_shift_overview("POS-OPEN-1"), {"blind_closing": 1})

    def test_not_counted_method_is_not_shown_to_a_blind_cashier(self, *_):
        with patch(f"{CREATION}.frappe", make_frappe(not_counted=("Tabby",))):
            shift = creation.make_closing_shift_from_opening(json.dumps(OPENING))["closing_shift"]
        self.assertEqual([r["mode_of_payment"] for r in shift["payment_reconciliation"]], ["Cash", "Card"])

    def test_not_counted_method_is_recorded_as_expected(self, *_):
        # Card used for 49.97 but ticked "Not counted at closing": no count needed, no difference
        submitted = {
            "pos_opening_shift": "POS-OPEN-1",
            "payment_reconciliation": [
                {"mode_of_payment": "Cash", "currency": "AED", "closing_amount_in_currency": 1000},
                {"mode_of_payment": "Tabby", "currency": "AED", "closing_amount_in_currency": 0},
            ],
        }
        with patch(f"{CREATION}.frappe", make_frappe(not_counted=("Card",))):
            doc = creation._blind_closing_doc(submitted, "Counter - 1")
        rows = {r.mode_of_payment: r for r in doc.tables["payment_reconciliation"]}
        self.assertAlmostEqual(rows["Card"].closing_amount_in_currency, 49.97)
        self.assertAlmostEqual(rows["Card"].closing_amount, 49.97)
        self.assertEqual(rows["Cash"].closing_amount_in_currency, 1000)


if __name__ == "__main__":
    unittest.main()
