"""Inspect supplied HTML as text for optional, local page-content evidence."""

from html.parser import HTMLParser
import re


MAX_ARTIFACT_BYTES = 64 * 1024
MAX_MARKUP_ELEMENTS = 2048
SOURCE = "provided-static-html"

PAGE_TAGS = frozenset({"html", "head", "body", "title", "main", "section", "article", "div", "p", "a", "form", "input"})
INERT_TAGS = frozenset({"iframe", "math", "noscript", "object", "script", "style", "svg", "template", "textarea", "title"})
TEXT_TAGS = frozenset({"script", "style", "textarea", "title"})
PASSWORD_HINTS = frozenset({"current-password", "new-password"})
CODE_HINTS = frozenset({"otp", "otp-code", "one-time-code", "verification-code", "رمز-التحقق", "رمز-التأكيد"})
PAYMENT_HINTS = frozenset({"cc-number", "cc-csc", "card-number", "credit-card-number", "cvv", "cvc", "رقم-البطاقة"})


class MarkupLimitReached(Exception):
    """The supplied document exceeds the bounded inspection budget."""


def normalize_hint(value):
    value = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "-", value)
    return re.sub(r"[\s_-]+", "-", value.casefold()).strip("-")


class FormEvidenceParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.elements = 0
        self.has_markup = False
        self.inert = []
        self.forms = []
        self.signals = set()

    def handle_starttag(self, tag, attrs):
        self.elements += 1
        if self.elements > MAX_MARKUP_ELEMENTS:
            raise MarkupLimitReached
        self.has_markup |= tag in PAGE_TAGS

        if self.inert and self.inert[-1] in TEXT_TAGS:
            return
        if tag in INERT_TAGS:
            self.inert.append(tag)
        if self.inert:
            return

        if tag == "form":
            self.forms.append(any(name == "hidden" for name, _ in attrs))
        elif tag == "input" and self.forms and not any(self.forms):
            self.inspect_input(dict(attrs))

    def handle_endtag(self, tag):
        if self.inert:
            if tag == self.inert[-1]:
                self.inert.pop()
        elif tag == "form" and self.forms:
            self.forms.pop()

    def inspect_input(self, attributes):
        input_type = (attributes.get("type") or "text").strip().casefold()
        if input_type not in {"text", "number", "tel", "password"} or {"hidden", "disabled", "readonly"} & attributes.keys():
            return
        autocomplete = set((attributes.get("autocomplete") or "").casefold().split())
        if input_type == "password" or autocomplete & PASSWORD_HINTS:
            self.signals.add("password-form")
        hints = autocomplete | {normalize_hint(attributes.get(name) or "") for name in ("name", "id", "aria-label")}
        if hints & CODE_HINTS:
            self.signals.add("verification-code-form")
        if hints & PAYMENT_HINTS:
            self.signals.add("payment-form")


def result(status, reason=None, signals=()):
    return {"status": status, "source": SOURCE, "reason": reason, "signals": sorted(signals)}


def inspect_page_artifact(artifact: bytes, *, identity_mismatch: bool = False) -> dict:
    """Report bounded observations from local UTF-8 bytes without fetching or retaining them.

    Identity mismatch must come from separate, trusted host evidence. Static
    form fields are neutral until corroborated. An artifact observes neither
    live reachability nor dynamically created or externally loaded forms.
    """
    if not isinstance(artifact, bytes) or not artifact:
        return result("unassessable", "missing-artifact")
    if len(artifact) > MAX_ARTIFACT_BYTES:
        return result("unassessable", "byte-limit")
    try:
        document = artifact.decode("utf-8-sig")
    except UnicodeDecodeError:
        return result("unassessable", "unsupported-encoding")

    parser = FormEvidenceParser()
    try:
        parser.feed(document)
        parser.close()
    except MarkupLimitReached:
        return result("unassessable", "element-limit")
    except (AssertionError, ValueError):
        return result("unassessable", "unsupported-markup")
    if not parser.has_markup:
        return result("unassessable", "no-html-markup")
    if parser.signals and identity_mismatch is True:
        parser.signals.add("authority-mismatch-sensitive-form")
    return result("observed", signals=parser.signals)
