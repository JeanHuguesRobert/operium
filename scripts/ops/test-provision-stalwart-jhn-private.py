import importlib.util
import io
import json
import pathlib
import unittest
from unittest.mock import patch

path = pathlib.Path(__file__).with_name("provision-stalwart-jhn-private-fracta2.py")
spec = importlib.util.spec_from_file_location("provision_stalwart", path)
provision = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provision)


class ProvisionTests(unittest.TestCase):
    def test_local_names_only(self):
        for name in ("john", "john-worker", "john-example-2"):
            self.assertEqual(provision.account_name(name), name)
        for name in ("admin", "john-", "john-A", "john-a@example.com", "john-../../x"):
            with self.assertRaises(Exception):
                provision.account_name(name)

    def test_session_verification_never_requires_a_secret_in_output(self):
        session = {"primaryAccounts": {"urn:ietf:params:jmap:mail": "a"}, "accounts": {"a": {}}}
        with patch.object(provision, "load_credential_file", return_value={"john-worker@" + provision.DOMAIN: "fixture-password"}), \
             patch.object(provision.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(session).encode())):
            provision.verify_mailbox_sessions(("john-worker",))
        with patch.object(provision, "load_credential_file", return_value={}):
            with self.assertRaisesRegex(RuntimeError, "credential missing"):
                provision.verify_mailbox_sessions(("john-worker",))


if __name__ == "__main__":
    unittest.main()
