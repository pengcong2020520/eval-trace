import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

source = Path(__file__).resolve().parents[1] / "app/eval/dspy-opt/compile_skill.py"
spec = importlib.util.spec_from_file_location("compile_skill", source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DatasetTests(unittest.TestCase):
    def row(self, identity, text="reviewed limit 500"):
        return {"id": identity, "source_documents": text, "user_goal": "write scope", "must_include": ["500"]}

    def test_content_leakage_is_blocked_even_with_changed_ids(self):
        with self.assertRaisesRegex(ValueError, "DATA_LEAKAGE"):
            module.assert_disjoint_splits([self.row("train")], [self.row("val", "reviewed   limit 500")], [self.row("hold", "different source")])

    def test_duplicate_within_split_and_empty_files_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "data.jsonl"
            p.write_text("")
            with self.assertRaisesRegex(ValueError, "EMPTY"):
                module.load_jsonl(p)
            p.write_text(json.dumps(self.row("a")) + "\n" + json.dumps(self.row("b")) + "\n")
            with self.assertRaisesRegex(ValueError, "DUPLICATE"):
                module.load_jsonl(p)

    def test_fixture_or_nonfinite_holdout_cannot_export(self):
        for score in [float("nan"), float("inf"), 89, 101]:
            with self.assertRaisesRegex(ValueError, "HOLDOUT_GATE_BLOCKED"):
                module.render_skill({"holdout_pct": score, "source": "live-dspy", "holdout_count": 20})
        with self.assertRaisesRegex(ValueError, "HOLDOUT_GATE_BLOCKED"):
            module.render_skill({"holdout_pct": 100, "source": "fixture", "holdout_count": 20})

    def test_validate_only_never_exports(self):
        fixtures = source.parent / "fixtures"
        args = ["--train", str(fixtures / "train.jsonl"), "--val", str(fixtures / "val.jsonl"), "--holdout", str(fixtures / "holdout.jsonl"), "--mode", "validate-only", "--out-skill", "should-not-exist.md"]
        with self.assertRaisesRegex(ValueError, "VALIDATE_ONLY_CANNOT_EXPORT"):
            module.main(args)

    def test_fixture_calibration_and_credential_urls_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "LIVE_CALIBRATION_REQUIRED"):
            module.validate_live_calibration({"source": "fixture"}, "model", "revision")
        with self.assertRaisesRegex(ValueError, "INVALID_ENDPOINT"):
            module.require_endpoint("https://name:secret@example.invalid/v1", "url")


if __name__ == "__main__":
    unittest.main()
