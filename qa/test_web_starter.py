import unittest
from fastapi.testclient import TestClient
from web_starter.app import app

# Document intake is retired at the gateway (web_starter/security.py) and answers
# 410 in production. These tests exercise the retired handlers *below* that block
# (gateway checks, engine, neural, storage), so the intake check is disabled for
# this module only. Production code has no switch for it; the block itself is
# tested in qa/test_document_intake_retired.py and qa/test_retired_intake_emulator.py.
from unittest.mock import patch as _retired_patch  # noqa: E402
_LEGACY_PIPELINE = _retired_patch("web_starter.security.retired_intake", return_value=False)


def setUpModule():
    _LEGACY_PIPELINE.start()


def tearDownModule():
    _LEGACY_PIPELINE.stop()


class WebStarter(unittest.TestCase):
    def setUp(self):
        self.client=TestClient(app)
        self.req={'text':'실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.','genre':'resume'}
    def review(self,req=None):
        r=self.client.post('/api/review',json=req or self.req); self.assertEqual(r.status_code,200); return r.json()
    def test_html_and_assets(self):
        for p in ('/','/style.css','/app.js'):
            r=self.client.get(p);self.assertEqual(r.status_code,200);self.assertEqual(r.headers['cache-control'],'no-store'); self.assertIn('content-security-policy',r.headers)
    def test_health(self):self.assertEqual(self.client.get('/api/health').json()['engine_version'],'5.0.0')
    def test_review(self):
        j=self.review();self.assertEqual(len(j['edits']),2);self.assertEqual(j['original'],j['output']);self.assertFalse(j['applied']);self.assertFalse(j['semantic_equivalence_verified']);self.assertEqual(j['preview'],'실무 경험을 쌓았습니다. 자료를 검토해 전달했습니다.')
    def test_partial_accept(self):
        j=self.review();r=self.client.post('/api/accept',json={**self.req,'source_sha256':j['source_sha256'],'selected_ids':[j['edits'][0]['id']]});self.assertEqual(r.status_code,200);self.assertEqual(r.json()['output'],'실무 경험을 쌓았습니다. 자료를 검토하여 전달했습니다.');self.assertTrue(r.json()['applied'])
    def test_invalid_ids_hash(self):
        j=self.review();i=j['edits'][0]['id']
        for h,ids in [('0'*64,[i]),(j['source_sha256'],[i,i]),(j['source_sha256'],['missing'])]:
            r=self.client.post('/api/accept',json={**self.req,'source_sha256':h,'selected_ids':ids});self.assertEqual(r.status_code,422)
    def test_invalid_input(self):
        for req in ({'text':''},{'text':'x'*20001},{'text':'private-value','genre':'wrong'},{'text':'x','use_generator':True}):
            r=self.client.post('/api/review',json=req);self.assertEqual(r.status_code,422);self.assertNotIn('private-value',r.text)
    def test_required(self):
        j=self.review({**self.req,'required':['실무 경험을 축적했습니다']});self.assertIn('실무 경험을 축적했습니다',j['preview'])
    def test_unicode(self):
        j=self.review({'text':'😀\n실무 경험을 축적했습니다.\n자료를 검토하여 전달했습니다.','genre':'resume'})
        self.assertEqual(j['offset_unit'],'unicode_codepoint')
        for e in j['edits']:
            self.assertEqual(j['original'][e['start']:e['end']],e['original']);self.assertEqual(j['preview'][e['preview_start']:e['preview_end']],e['replacement'])
    def test_no_change(self):
        j=self.review({'text':'자료는 그대로 유지합니다.'});self.assertEqual(j['preview'],j['original']);self.assertEqual(j['edits'],[])
    def test_research_and_files_not_exposed(self):
        for p in ('/api/v1/feedback','/api/v1/editorial/review','/private_reference/hwt_self_intro_input.txt','/docs','/hwt_engine_v50/README.md'):
            self.assertIn(self.client.get(p).status_code,(404,405));self.assertIn(self.client.post(p,json={}).status_code,(404,405))
    def test_cross_origin_and_type(self):
        self.assertEqual(self.client.post('/api/review',json=self.req,headers={'origin':'https://example.org'}).status_code,403);self.assertEqual(self.client.post('/api/review',data='x').status_code,415)
if __name__=='__main__':unittest.main()
