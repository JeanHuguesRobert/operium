import sys
import unittest
from copy import deepcopy
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent / "hosted-router"))
from instance_projection import plan_workspace, plan_workspaces, workspace_identity


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        self.instance = {"id": "00000000-0000-0000-0000-000000000042",
                         "canonical_slug": "person-example", "status": "provisional"}
        self.config = {"instance_id": self.instance["id"], "key": "personal_twin_services",
                       "is_public": False, "is_secret": False,
                       "value_json": {"schema": "cogentia.personal-twin-services/v1",
                                      "services": [
                                          {"kind": "gmail", "address": "old@example.invalid"},
                                          {"kind": "hosted_browser", "login": "legacy",
                                           "unix_user": "hosted-legacy", "host": "node:demo",
                                           "kasm_port": 8445, "status": "verified",
                                           "access": "not_delegated"}]}}

    def test_existing_slug_and_email_independence(self):
        a = plan_workspace(self.instance, self.config)
        self.config["value_json"]["services"][0]["address"] = "new@example.invalid"
        b = plan_workspace(self.instance, self.config)
        self.assertEqual(a, b)
        self.assertEqual(a["desired"]["unix_user"], "hosted-person-example")
        self.assertEqual(a["desired"]["url"], "https://person-example.browser.fractavolta.com/")
        self.assertEqual(a["recorded_binding"]["login"], "legacy")
        self.assertFalse(a["applied"])
        self.assertNotIn("example.invalid", str(a))

    def test_scope_and_archival(self):
        for key, value in (("instance_id", "other"), ("is_public", True), ("is_secret", True)):
            config = dict(self.config, **{key: value})
            with self.assertRaises(ValueError):
                plan_workspace(self.instance, config)
        with self.assertRaises(ValueError):
            plan_workspace(dict(self.instance, status="archived"), self.config)

    def test_collision_and_invalid_slug(self):
        for slug in ("../person", "a" * 26, "person-", "Person", "a.b"):
            with self.assertRaises(ValueError):
                workspace_identity(dict(self.instance, canonical_slug=slug))
        with self.assertRaises(ValueError):
            plan_workspaces([(self.instance, self.config), (self.instance, self.config)])

    def test_no_mutation_and_single_binding(self):
        original = deepcopy(self.config)
        plan_workspace(self.instance, self.config)
        self.assertEqual(original, self.config)
        self.config["value_json"]["services"].append({"kind": "hosted_browser"})
        with self.assertRaises(ValueError):
            plan_workspace(self.instance, self.config)


if __name__ == "__main__":
    unittest.main()
