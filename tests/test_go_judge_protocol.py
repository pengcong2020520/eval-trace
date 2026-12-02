import importlib.util
import json
from pathlib import Path
from unittest import mock
import unittest

source = Path(__file__).resolve().parents[1] / 'app/eval/dspy-opt/compile_skill.py'
spec = importlib.util.spec_from_file_location('compile_skill_protocol', source)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
MODEL = 'deepseek-v4.1-flash'
REVISION = 'deepseek/deepseek-v4.1-flash-1017'
ENTRY = {'id': MODEL, 'canonical_id': REVISION, 'release_date': '2026-10-17', 'last_updated': '2026-10-17'}
RUBRIC = {'id': 'scope', 'version': 'v1', 'instruction': 'Use only supported facts.'}


class GoProtocolTests(unittest.TestCase):
    def responses(self, drift=False):
        calls = []
        counts = {'catalog': 0, 'model': 0}

        def reply(req, maximum=262144):
            calls.append(req)
            if req.full_url.endswith('/models'):
                counts['catalog'] += 1
                entry = {**ENTRY, 'created': counts['catalog']}
                if drift and counts['catalog'] == 2:
                    entry['last_updated'] = '2026-10-18'
                return {'data': [entry]}
            counts['model'] += 1
            return {'id': 'protocol-' + str(counts['model']), 'model': MODEL,
                    'choices': [{'message': {'content': json.dumps({'A': {'pass': True, 'evidenceQuotes': ['valid output']}, 'B': {'pass': True, 'evidenceQuotes': ['valid output']}})}}]}
        return calls, reply

    def test_own_user_agent_and_stable_case_session_with_catalog_proof(self):
        calls, reply = self.responses()
        context = module.revision_context(module.GO_BASE_URL, 'catalog-attested')
        with mock.patch.object(module, 'http_json', reply):
            self.assertTrue(module.binary_judge(module.GO_BASE_URL, 'protocol-key', MODEL, REVISION, RUBRIC, 'source facts', 'valid output', 'catalog-attested', context))
        self.assertEqual(len(calls), 4)
        sessions = []
        for req in calls:
            headers = {k.lower(): v for k, v in req.header_items()}
            self.assertEqual(headers['user-agent'], 'eval-trace/0.2.0')
            sessions.append(headers['x-opencode-session'])
        self.assertEqual(len(set(sessions)), 1)
        self.assertEqual(sessions[0], module.digest({'rubric': RUBRIC, 'input': 'source facts'}))
        self.assertNotIn('authorization', {k.lower(): v for k, v in calls[0].header_items()})

    def test_catalog_drift_is_rejected_and_default_does_not_accept_an_alias_as_revision(self):
        _, reply = self.responses(drift=True)
        context = module.revision_context(module.GO_BASE_URL, 'catalog-attested')
        with mock.patch.object(module, 'http_json', reply), self.assertRaisesRegex(ValueError, 'JUDGE_CATALOG_DRIFT'):
            module.binary_judge(module.GO_BASE_URL, 'protocol-key', MODEL, REVISION, RUBRIC, 'source facts', 'valid output', 'catalog-attested', context)
        _, reply = self.responses()
        with mock.patch.object(module, 'http_json', reply), self.assertRaisesRegex(ValueError, 'JUDGE_REVISION_UNVERIFIED'):
            module.binary_judge(module.GO_BASE_URL, 'protocol-key', MODEL, REVISION, RUBRIC, 'source facts', 'valid output')

    def test_sidecar_context_requires_explicit_trusted_gateway_and_parent_header(self):
        base = 'http://go-gateway:18080/v1'
        with self.assertRaises(ValueError):
            module.revision_context(base, 'catalog-attested', base, base, None)
        context = module.revision_context(base, 'catalog-attested', base, base, 'opencode-go')
        calls, reply = self.responses()
        with mock.patch.object(module, 'http_json', reply):
            self.assertTrue(module.binary_judge(base, 'parent-protocol-key', MODEL, REVISION, RUBRIC, 'source facts', 'valid output', 'catalog-attested', context))
        headers = {k.lower(): v for k, v in calls[0].header_items()}
        self.assertEqual(calls[0].full_url, base + '/models')
        self.assertEqual(headers['authorization'], 'Bearer parent-protocol-key')


if __name__ == '__main__':
    unittest.main()
