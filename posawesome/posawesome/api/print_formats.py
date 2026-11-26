# -*- coding: utf-8 -*-
# Copyright (c) 2024, yosys solutions and contributors
# For license information, please see license.txt

from __future__ import unicode_literals
import frappe


@frappe.whitelist()
def get_print_formats(doctype):
    print_formats = frappe.get_all("Print Format", filters={"doc_type": doctype}, fields=["name"])
    return [p.name for p in print_formats]


@frappe.whitelist()
def get_offline_print_context(pos_profile=None):
    """Data the offline raw receipt needs, cached by the POS while online.

    The server-rendered raw print format reads the Company header and the cashier's
    first name itself; offline the POS cannot, so it keeps this copy
    (frontend/src/offline/printContext.ts).
    """
    from posawesome.posawesome.api.pos_access import get_authorized_pos_profile

    try:
        profile = get_authorized_pos_profile(pos_profile)
    except (frappe.PermissionError, frappe.ValidationError, frappe.DoesNotExistError):
        # Runs in the background on every POS load: no context rather than an error popup.
        frappe.clear_last_message()
        return {"company": {}, "user_first_names": {}}

    company = {}
    if profile.company:
        company = frappe.db.get_value(
            "Company",
            profile.company,
            ["name", "registration_details", "phone_no", "tax_id"],
            as_dict=True,
        ) or {}

    users = {row.user for row in profile.get("applicable_for_users") or [] if row.user}
    users.add(frappe.session.user)
    first_names = {}
    if users:
        for row in frappe.get_all(
            "User",
            filters={"name": ["in", list(users)]},
            fields=["name", "first_name"],
        ):
            first_names[row.name] = row.first_name or ""

    return {"company": company, "user_first_names": first_names}
