import unittest
from copy import deepcopy
from pathlib import Path

from teaching.operations import validate_operation
from teaching.run import read_json
from teaching.workflow import dump, error_issue


ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "fixtures" / "teaching-cases.json"
SHARED = ROOT / "examples.json"
DOCS_SHARED = ROOT.parent.parent / "Cube.Cute-docs" / "docs" / "development" / "examples.json"


def refs_of(output):
    """Every version an operation output cites, as the range the application registered."""
    refs = list(output.get("used_refs", []))
    for item in output.get("feedback", []):
        refs.extend(item.get("refs", []))
    for item in output.get("evidence", []):
        refs.append(item["record_ref"])
    for item in output.get("suggestions", []):
        refs.extend(item.get("refs", []))
    unique = {}
    for ref in refs:
        unique.setdefault((ref["kind"], ref["id"], ref["revision"], dump(ref.get("locator", {}))), ref)
    return list(unique.values())


class Operations(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixtures = read_json(FIXTURES)
        cls.cases = cls.fixtures["operations"]
        cls.examples = read_json(SHARED)

    def assert_issue(self, code, action, *args):
        with self.assertRaises(ValueError) as raised:
            action(*args)
        self.assertEqual(error_issue(raised.exception)["code"], code)

    def test_fixture_operations(self):
        for name, case in self.cases.items():
            with self.subTest(case=name):
                verdict = validate_operation(case["role"], case["operation"], case["request"], case["output"])
                self.assertEqual(verdict["outcome"], case["expected"]["outcome"])
                if "code" in case["expected"]:
                    self.assertEqual(verdict["issues"][0]["code"], case["expected"]["code"])

    def test_unknown_operation_is_a_contract_error(self):
        self.assert_issue("UNKNOWN_OPERATION", validate_operation, "teacher", "unknown", {}, {})
        self.assert_issue("UNKNOWN_OPERATION", validate_operation, "keeper", "ask", {}, {})

    def test_shared_feedback_cases_validate(self):
        for key in ("feedback_case", "insufficient_basis_case"):
            with self.subTest(case=key):
                output = self.examples[key]["teacher_output"]
                verdict = validate_operation("teacher", "check", {"allowed_refs": refs_of(output)}, output)
                self.assertEqual(verdict, {"outcome": "ok", "issues": []})

    def test_insufficient_basis_never_becomes_a_correction(self):
        output = self.examples["insufficient_basis_case"]["teacher_output"]
        self.assertEqual([item["category"] for item in output["feedback"]], ["insufficient_basis"])
        self.assertEqual(output["evidence"], [])
        self.assertFalse(self.examples["insufficient_basis_case"]["expected"]["requires_correction"])

    def test_keeper_relation_cases_match_the_operation_shape(self):
        for key in ("related", "incorrect_variant", "shared_concept"):
            with self.subTest(case=key):
                hint = self.examples["keeper_case"][key]
                output = {field: hint[field] for field in (
                    "target_node_ref", "knowledge_point_id", "relation_kind", "reason_md", "source_refs")}
                verdict = validate_operation("keeper", "find_related", {"allowed_refs": hint["source_refs"]}, output)
                self.assertEqual(verdict, {"outcome": "ok", "issues": []})

    def test_exam_operations(self):
        fixtures = self.fixtures
        check = fixtures["exam_check"]
        self.assertEqual(validate_operation("teacher", "exam_check", check["input"], check["expected"]),
                         {"outcome": "ok", "issues": []})
        late = fixtures["exam_check_late"]
        self.assertEqual(validate_operation("teacher", "exam_check", {}, late["expected"]),
                         {"outcome": "ok", "issues": []})
        rules = fixtures["exam_rule_reply"]
        self.assertEqual(validate_operation("teacher", "exam_rules", rules["input"], rules["expected"]),
                         {"outcome": "ok", "issues": []})
        review = fixtures["exam_review"]
        request = {"allowed_refs": review["expected"]["used_refs"]}
        self.assertEqual(validate_operation("teacher", "exam_review", request, review["expected"]),
                         {"outcome": "ok", "issues": []})

    def test_exam_rules_cannot_cite_or_teach(self):
        cited = {"reply_md": "可以跳过。", "used_refs": [{"kind": "record", "id": "rec", "revision": 1}]}
        verdict = validate_operation("teacher", "exam_rules", {}, cited)
        self.assertEqual(verdict["issues"][0]["code"], "EXAM_RULES_CITATION")
        taught = {"reply_md": "可以跳过。", "feedback": [{"target_record_ref": {"kind": "record", "id": "r", "revision": 1},
                                                          "category": "error", "severity": "low", "hint_md": "看例子。"}]}
        verdict = validate_operation("teacher", "exam_rules", {}, taught)
        self.assertEqual(verdict["issues"][0]["code"], "EXAM_RULES_TEACHING_OUTPUT")

    def test_normalised_records_stay_graph_level_and_obsidian_native(self):
        case = deepcopy(self.cases["normalize_records"])
        record = case["output"]["records"][0]
        record["node_id"] = "node_b"
        verdict = validate_operation(case["role"], case["operation"], case["request"], case["output"])
        self.assertEqual(verdict["issues"][0]["code"], "UNEXPECTED_NODE")

        case = deepcopy(self.cases["normalize_records"])
        case["output"]["records"][0]["body_md"] = "<p>到期时刻</p>"
        verdict = validate_operation(case["role"], case["operation"], case["request"], case["output"])
        self.assertEqual(verdict["issues"][0]["code"], "HTML_IN_BODY")

        case = deepcopy(self.cases["normalize_records"])
        case["output"]["knowledge_points"][1]["id"] = "kp_ttl_expiry_notes"
        verdict = validate_operation(case["role"], case["operation"], case["request"], case["output"])
        self.assertEqual(verdict["issues"][0]["code"], "DUPLICATE_KNOWLEDGE_POINT")

    def test_deduplication_must_point_at_an_existing_knowledge_point(self):
        case = deepcopy(self.cases["normalize_records"])
        case["output"]["knowledge_points"][1]["duplicate_of_id"] = "kp_unknown"
        verdict = validate_operation(case["role"], case["operation"], case["request"], case["output"])
        self.assertEqual(verdict["issues"][0]["code"], "UNKNOWN_KNOWLEDGE_POINT")

    @unittest.skipUnless(DOCS_SHARED.exists(), "the docs checkout is not next to this workspace")
    def test_shared_examples_match_the_docs_branch(self):
        self.assertEqual(SHARED.read_text(encoding="utf-8"), DOCS_SHARED.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
