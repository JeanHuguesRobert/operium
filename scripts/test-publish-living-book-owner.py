#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import subprocess
import unittest

spec=importlib.util.spec_from_file_location('owner',Path(__file__).parent/'ops/publish-living-book-owner.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
REQ={'op':'living-book.publish','book_id':'privai','release':'privai-resources-'+'a'*64,
     'expected_current':'old','receipt_sha256':'b'*64}
POL={'schema':'cogentia.living-book-publication.owner-policy/v1','enabled':True,
     'target':'node:fracta2','authority':'node-owner-local-role','socket_gid':1001,'books':{'privai':{'origin_slug':'privai','canonical_host':'privai.acorsica.org'}}}

DESC=POL['books']['privai']

class PublicationTests(unittest.TestCase):
    def test_request(self):
        self.assertTrue(m.request_valid(REQ))
        for change in ({'candidate':'/etc'},{'host':'other.example'},{'op':'run'},
                       {'expected_current':'../old'},{'release':'../privai'},{'receipt_sha256':'x'},
                       {'book_id':'capable'},{'expected_current':'@absent'}):
            self.assertFalse(m.request_valid({**REQ,**change}),change)
    def test_policy(self):
        self.assertTrue(m.policy_valid(POL,1001))
        for change in ({'enabled':False},{'books':['capable']},{'books':['privai','privai']},
                       {'socket_gid':0},{'target':'node:other'}):
            self.assertFalse(m.policy_valid({**POL,**change},1001))
    def fixture(self,fail=None,current=False):
        calls=[]
        def run(user,mode,args):
            calls.append((user,mode,args))
            if mode==fail:raise subprocess.TimeoutExpired('fixture',1)
            if mode=='--check':return {'status':'PRECHECK_PASS'}
            if mode=='--activate':return {'status':'CURRENT_VERIFIED' if current else 'ACTIVATED_VERIFIED'}
            return {**REQ,'status':'LIVE_VERIFIED','receipt_persisted':True}
        return calls,run
    def test_success_and_retry(self):
        for current in (False,True):
            calls,run=self.fixture(current=current)
            result=m.publish(REQ,lambda b:DESC if b=='privai' else None,run)
            self.assertTrue(result['ok'])
            self.assertEqual([(u,mode) for u,mode,_ in calls],[('ubuntu','--check'),('www-data','--activate'),('ubuntu','--verify-live')])
            self.assertIn(str(m.INBOX/REQ['release']),calls[0][2])
            self.assertIn('privai.acorsica.org',calls[1][2])
    def test_composed_adapter_is_explicit(self):
        descriptor={'origin_slug':'capable','canonical_host':'capable.acorsica.org',
                    'composition_adapter':'prepare-capable-composed-release'}
        self.assertTrue(m.policy_valid({**POL,'books':{**POL['books'],'capable':descriptor}},1001))
        self.assertFalse(m.policy_valid({**POL,'books':{'capable':DESC}},1001))
        self.assertFalse(m.policy_valid({**POL,'books':{'other':descriptor}},1001))
        req={**REQ,'book_id':'capable','release':'capable-work-'+'a'*64}
        self.assertTrue(m.request_valid(req))
        self.assertFalse(m.request_valid({**req,'release':'capable-resources-'+'a'*64}))
        calls,run=self.fixture()
        # The fixture returns PrivAI's receipt, so the final identity check refuses it.
        self.assertFalse(m.publish(req,lambda b:descriptor,run)['ok'])
        self.assertIn('--composition-adapter',calls[1][2])
        self.assertEqual(calls[1][0],'www-data')
    def test_no_authority_no_worker(self):
        calls,run=self.fixture()
        self.assertFalse(m.publish(REQ,lambda b:False,run)['ok'])
        self.assertEqual(calls,[])
    def test_revocation_before_activation(self):
        calls,run=self.fixture()
        verdicts=iter([DESC,None])
        self.assertFalse(m.publish(REQ,lambda b:next(verdicts),run)['ok'])
        self.assertEqual(len(calls),1)
    def test_uncertain_effect(self):
        for mode,state,n in [('--check','not_dispatched',1),('--activate','activation_dispatched',2),('--verify-live','activated_unverified',3)]:
            calls,run=self.fixture(fail=mode)
            r=m.publish(REQ,lambda b:DESC,run)
            self.assertFalse(r['ok']);self.assertEqual(r['effect_state'],state);self.assertEqual(len(calls),n)
if __name__=='__main__':unittest.main()
