import json
import unittest

from page_artifact import MAX_ARTIFACT_BYTES, MAX_MARKUP_ELEMENTS, inspect_page_artifact


class PageArtifactTests(unittest.TestCase):
    def test_healthy_text_and_sensitive_fields_are_only_observations(self):
        ordinary = inspect_page_artifact(b"<main><p>Project information</p></main>")
        self.assertEqual(ordinary["status"], "observed")
        self.assertEqual(ordinary["signals"], [])

        credentials = inspect_page_artifact(b'<form><input type="password" name="password"></form>')
        self.assertEqual(credentials["status"], "observed")
        self.assertEqual(credentials["signals"], ["password-form"])

    def test_all_three_form_categories_are_reported_without_form_values(self):
        markup = """<main><form>
            <input autocomplete="section-login new-password" value="fictional-secret-for-test">
            <input name="verificationCode" value="fictional-otp-for-test">
            <input type="tel" aria-label="رقم البطاقة" value="fictional-payment-for-test">
            </form></main>""".encode()
        observation = inspect_page_artifact(markup)
        self.assertEqual(observation["signals"], ["password-form", "payment-form", "verification-code-form"])
        self.assertEqual(observation["source"], "provided-static-html")
        self.assertNotIn("fictional-", json.dumps(observation))

    def test_host_mismatch_has_to_be_corroborated_by_a_sensitive_form(self):
        markup = b'<form><input autocomplete="one-time-code"></form>'
        separate_evidence = inspect_page_artifact(markup, identity_mismatch=True)
        self.assertEqual(separate_evidence["signals"], ["authority-mismatch-sensitive-form", "verification-code-form"])

        no_sensitive_form = inspect_page_artifact(b'<form><input name="search"></form>', identity_mismatch=True)
        self.assertEqual(no_sensitive_form["signals"], [])

    def test_ignores_template_form_fields_and_unsupported_contexts(self):
        markup = b"""<main>
            <template><form><input type="password"></form></template>
            <p><input type="password"></p>
            <form hidden><input type="password"></form>
            <form><input type="hidden" autocomplete="one-time-code"><input name="cvv" disabled></form>
            <form><input name="tracking-code"></form>
            </main>"""
        self.assertEqual(inspect_page_artifact(markup)["signals"], [])

    def test_artifact_budgets_and_unsupported_input_do_not_return_partial_evidence(self):
        cases = [
            (b"", "missing-artifact"),
            (b"unstructured content", "no-html-markup"),
            (b"\xff", "unsupported-encoding"),
            (b" " * (MAX_ARTIFACT_BYTES + 1), "byte-limit"),
            (b'<form><input type="password"></form>' + b"<p>sample</p>" * MAX_MARKUP_ELEMENTS, "element-limit"),
        ]
        for artifact, reason in cases:
            with self.subTest(reason=reason):
                observed = inspect_page_artifact(artifact, identity_mismatch=True)
                self.assertEqual(observed["status"], "unassessable")
                self.assertEqual(observed["reason"], reason)
                self.assertEqual(observed["signals"], [])


if __name__ == "__main__":
    unittest.main()
