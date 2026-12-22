#!/usr/bin/env python3
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import subprocess
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('frontend', Path(__file__).with_name('publish-jhn-frontend.py'))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
A='a'*40; B='b'*40

class Convergence(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name); self.live=self.root/'live'; self.state=self.root/'state'; self.state.mkdir()
        self.stage=self.state/'.candidate'; self.candidate=self.stage/'dist-jhn'
        self.patches=[patch.object(m,'LIVE',self.live),patch.object(m,'STATE',self.state),patch.object(m,'backend_ready',return_value=True),patch.object(m,'remote_head',return_value=B)]
        for p in self.patches:p.start();self.addCleanup(p.stop)
        self.tree(self.live,b'old'); self.tree(self.candidate,b'new')
    def tree(self,root,static):
        (root/'assets').mkdir(parents=True)
        (root/'index.html').write_text('<script src="/assets/index-same.js"></script>')
        (root/'assets/index-same.js').write_text('https://fixture.supabase.co')
        (root/'static.txt').write_bytes(static)
    def pending(self):
        return {'schema':m.SCHEMA,'source_sha':B,**m.fingerprint(self.candidate),'previous_index_sha256':m.fingerprint(self.live)['index_sha256'],'previous_identity':m.identity(self.live),'candidate_identity':m.identity(self.candidate),'live':str(self.live)}
    def install_pending(self):
        p=self.pending();m.write_json(self.state/'pending.json',p);return p
    def public(self,root,receipt):return m.fingerprint(root)
    def test_equal_index_still_exchanges_tree_and_reclaims_generated_previous(self):
        p=self.install_pending()
        self.assertEqual(p['previous_index_sha256'],p['index_sha256'])
        with patch.object(m,'verified_public',side_effect=self.public):
            r=m.finish_pending(p,self.stage,B)
        self.assertEqual((self.live/'static.txt').read_bytes(),b'new')
        self.assertEqual(r['source_sha'],B); self.assertFalse(self.stage.exists())
        self.assertFalse((self.state/'pending.json').exists())
        self.assertEqual(m.read_json(self.state/'active.json')['candidate_identity'],m.identity(self.live))
    def test_interruption_after_exchange_never_reverses_exchange(self):
        p=self.install_pending();m.swap(self.live,self.candidate)
        with patch.object(m,'verified_public',side_effect=ValueError('public_frontend_content_mismatch')):
            with self.assertRaises(ValueError):m.finish_pending(p,self.stage,B)
        self.assertEqual((self.live/'static.txt').read_bytes(),b'new');self.assertTrue(self.stage.exists())
        with patch.object(m,'verified_public',side_effect=self.public):
            m.finish_pending(p,self.stage,B)
        self.assertEqual((self.live/'static.txt').read_bytes(),b'new');self.assertFalse(self.stage.exists())
    def test_superseded_candidate_not_published(self):
        p=self.install_pending()
        self.assertIsNone(m.finish_pending(p,self.stage,A));self.assertFalse(self.stage.exists())
        self.assertEqual((self.live/'static.txt').read_bytes(),b'old')
    def test_public_evidence_checks_bytes_not_only_status(self):
        fp=m.fingerprint(self.live)
        def fetch(url,status=200):
            if status!=200:return b''
            return (self.live/'assets/index-same.js').read_bytes() if url.endswith(fp['asset']) else (self.live/'index.html').read_bytes()
        self.assertEqual(m.verified_public(self.live,fp,fetch),fp)
        with self.assertRaisesRegex(ValueError,'public_frontend_content_mismatch'):
            m.verified_public(self.live,fp,lambda u,s=200:b'wrong')
    def test_build_selection_exact_revision_and_workflow_artifact(self):
        def run(id,sha=A,conclusion='success',status='completed'):
            return dict(id=id,head_sha=sha,head_branch='main',event='workflow_dispatch',status=status,conclusion=conclusion)
        a={'name':'jhn-dist','expired':False,'digest':'sha256:'+'1'*64,'id':2,'size_in_bytes':5}
        self.assertEqual(m.build_choice([run(1,B),run(2)],lambda _: [a],A),('artifact_ready',(2,a)))
        self.assertEqual(m.build_choice([run(1,B)],lambda _: [a],A)[0],'build_required')
        self.assertEqual(m.build_choice([run(1,status='queued')],lambda _: [a],A)[0],'awaiting_build')
        self.assertEqual(m.build_choice([run(1,conclusion='failure')],lambda _: [a],A)[0],'build_failed')
        self.assertEqual(m.build_choice([run(1)],lambda _: [{**a,'expired':True}],A)[0],'artifact_unavailable')
        self.assertEqual(m.build_choice([run(1)],lambda _: [{**a,'digest':None}],A)[0],'artifact_unavailable')
    def test_archive_rejects_traversal_and_links(self):
        for name,kind in [('dist-jhn/../bad',tarfile.REGTYPE),('dist-jhn/link',tarfile.SYMTYPE)]:
            with self.subTest(name=name):
                d=Path(tempfile.mkdtemp(dir=self.root));archive=d/'artifact.zip';buf=io.BytesIO()
                with tarfile.open(fileobj=buf,mode='w:gz') as t:
                    info=tarfile.TarInfo(name); info.type=kind;info.size=0
                    if kind==tarfile.SYMTYPE:info.linkname='/etc/passwd'
                    t.addfile(info)
                with zipfile.ZipFile(archive,'w') as z:z.writestr('jhn-dist.tar.gz',buf.getvalue())
                with self.assertRaisesRegex(ValueError,'unexpected_build_tree_member'):m.extract_artifact(archive,d)
    def test_single_build_dispatch_for_same_source(self):
        receipt={'schema':m.SCHEMA,'source_sha':A,'live':str(self.live)};m.write_json(self.state/'active.json',receipt)
        with patch.object(m,'equivalent',return_value=False),patch.object(m,'api',return_value={'workflow_runs':[]}),patch.object(m,'run',return_value=b'') as run:
            self.assertEqual(m.converge()['detail']['state'],'awaiting_build')
            self.assertEqual(m.converge()['detail']['state'],'awaiting_build')
            self.assertEqual(run.call_count,1)
        intent=m.read_json(self.state/'build-request.json')
        self.assertEqual((intent['source_sha'],intent['submitted'],intent['observed_run_ids'],intent['replacement']),(B,True,[],False))
    def test_current_does_not_dispatch_or_prepare(self):
        receipt={'schema':m.SCHEMA,'source_sha':A,'live':str(self.live)};m.write_json(self.state/'active.json',receipt)
        with patch.object(m,'equivalent',return_value=True),patch.object(m,'verified_public',side_effect=self.public),patch.object(m,'api') as api:
            r=m.converge()
        api.assert_not_called();self.assertEqual(r['detail']['state'],'current');self.assertTrue(r['detail']['source_compatible']);self.assertEqual(r['detail']['active'],A)

    def test_terminal_failure_or_expiration_rebuilds_once_then_stops(self):
        for state in ('build_failed','artifact_unavailable'):
            with self.subTest(state=state):
                file=self.state/'build-request.json';file.unlink(missing_ok=True)
                r=lambda id: dict(id=id,head_sha=B,head_branch='main',event='workflow_dispatch',status='completed')
                with patch.object(m,'run',return_value=b'') as run:
                    first=m.recover_build(state,[r(1)],B,A,now=lambda:1000)
                    self.assertTrue(first['detail']['replacement_build'])
                    waiting=m.recover_build(state,[r(1)],B,A,now=lambda:1001)
                    self.assertEqual(waiting['detail']['state'],'awaiting_build')
                    failed=m.recover_build(state,[r(1),r(2)],B,A,now=lambda:1002)
                    self.assertEqual(failed['detail']['state'],state)
                    self.assertTrue(failed['detail']['recovery_exhausted'])
                    self.assertEqual(run.call_count,1)
                    self.assertIn('artifact_only=true',run.call_args.args[0])
    def test_unknown_dispatch_is_not_replayed_even_after_deadline(self):
        with patch.object(m,'run',side_effect=subprocess.TimeoutExpired('gh',30)) as run:
            self.assertEqual(m.recover_build('build_required',[],B,A,now=lambda:1000)['detail']['state'],'build_dispatch_unconfirmed')
            self.assertEqual(m.recover_build('build_required',[],B,A,now=lambda:5000)['detail']['state'],'build_dispatch_unconfirmed')
            self.assertEqual(run.call_count,1)
    def test_ack_without_run_becomes_unconfirmed(self):
        with patch.object(m,'run',return_value=b'') as run:
            self.assertEqual(m.recover_build('build_required',[],B,A,now=lambda:1000)['detail']['state'],'awaiting_build')
            self.assertEqual(m.recover_build('build_required',[],B,A,now=lambda:1600)['detail']['state'],'build_dispatch_unconfirmed')
            self.assertEqual(run.call_count,1)
    def test_existing_terminal_runs_bound_automatic_recovery(self):
        runs=[dict(id=id,head_sha=B,head_branch='main',event='workflow_dispatch') for id in (1,2)]
        with patch.object(m,'run') as run:
            self.assertTrue(m.recover_build('build_failed',runs,B,A)['detail']['recovery_exhausted'])
            run.assert_not_called()
    def test_new_source_has_own_recovery_and_stale_source_does_not_dispatch(self):
        m.write_json(self.state/'build-request.json',{'source_sha':A,'submitted':False,'replacement':True})
        with patch.object(m,'run',return_value=b'') as run:
            with patch.object(m,'remote_head',return_value=A):
                self.assertEqual(m.recover_build('build_required',[],B,A)['detail']['state'],'source_advanced')
            run.assert_not_called()
            self.assertEqual(m.recover_build('build_required',[],B,A)['detail']['state'],'awaiting_build')
            self.assertEqual(run.call_count,1)

    def test_shared_recovery_never_promotes_unknown_to_repeatable(self):
        decide=m.repair_decision
        for state in ('build_required','build_failed','artifact_unavailable'):
            self.assertEqual(decide(state=state,unresolved=True),'reconcile')
            self.assertEqual(decide(state=state,unresolved=True,acknowledged=True,age_seconds=50),'wait')
            self.assertEqual(decide(state=state,unresolved=True,acknowledged=True,age_seconds=600),'reconcile')
            self.assertEqual(decide(state=state,attempts=0),'commission')
            self.assertEqual(decide(state=state,attempts=1),'commission')
            self.assertEqual(decide(state=state,attempts=2),'forward_repair')
        for state in ('current','verified','artifact_ready','backend_not_current','deferred_resources'):
            self.assertEqual(decide(state=state),'observe')
        self.assertEqual(decide(state='awaiting_build'),'wait')

if __name__=='__main__':unittest.main()
