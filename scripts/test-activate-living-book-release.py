#!/usr/bin/env python3
"""Exercise the shared activation kernel under a temporary unprivileged owner."""
import importlib.util
import json
from pathlib import Path
import tempfile

spec=importlib.util.spec_from_file_location('activation',Path(__file__).parent/'ops/activate-living-book-release.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

def reject(fn, expected):
    try: fn()
    except (ValueError,OSError) as exc: assert expected in str(exc), exc
    else: raise AssertionError('Expected rejection: '+expected)

with tempfile.TemporaryDirectory(prefix='lbf-activation-test-') as td:
    root=Path(td); web=root/'www'; web.mkdir(); receipts=root/'receipts'; receipts.mkdir()
    for book,slug in [('alpha','alpha'),('second-book','secondbook')]:
        host=slug+'.example'; site=web/slug; releases=site/'releases'; releases.mkdir(parents=True)
        old=releases/'legacy'; old.mkdir(); (old/'index.html').write_bytes(b'old'); current=site/'current'; current.symlink_to(old)
        (old/'editions').mkdir(); (old/'editions/n0.pdf').write_bytes(b'frozen')
        data={'index.html':b'new','ressources/index.html':b'index','book.pdf':b'pdf bytes','editions/n0.pdf':b'frozen'}
        meta=m.metadata(data); tree=m.tree(meta); candidate=root/(book+'-resources-'+tree); (candidate/'site').mkdir(parents=True)
        for name,raw in data.items():
            target=candidate/'site'/name; target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(raw)
        r={'schema':'living-book.resource-release/v1','book_id':book,'canonical_host':host,'status':'working-non-frozen','outcome':'RELEASE_PREPARED','release':candidate.name,'tree_sha256':tree,'base_tree_sha256':m.tree(m.inventory(old)),'files':meta}
        raw=json.dumps(r).encode(); (candidate/'receipt.json').write_bytes(raw); sha=m.digest(raw)
        def call(apply=False,old_name='legacy',digest=sha): return m.execute(web,book,slug,host,old_name,candidate,digest,apply)
        assert call()['activation_needed']; assert current.resolve()==old
        reject(lambda:m.check_current(site,releases,'legacy',{**r,'files':{**r['files'],'editions/n0.pdf':m.metadata({'x':b'altered'})['x']}}),'changes frozen editions')
        reject(lambda:m.check_current(site,releases,'legacy',{**r,'files':{n:v for n,v in r['files'].items() if not n.startswith('editions/')}}),'changes frozen editions')

        reject(lambda:call(digest='0'*64),'Receipt digest mismatch')
        reject(lambda:call(old_name='other'),'Current changed')
        p=candidate/'site'/'book.pdf'; p.write_bytes(b'wrong'); reject(call,'Candidate bytes differ'); p.write_bytes(data['book.pdf'])
        p.unlink(); p.symlink_to(old/'index.html'); reject(call,'Nonregular'); p.unlink(); p.write_bytes(data['book.pdf'])
        assert call(True)['status']=='ACTIVATED_VERIFIED'; assert current.resolve()==releases/candidate.name
        assert call(True)['status']=='CURRENT_VERIFIED'; assert (old/'index.html').read_bytes()==b'old'
        def fetch(url): return data[url.split(host+'/',1)[1]]
        reject(lambda:m.verify_live(web,receipts,book,slug,host,candidate,sha,True,lambda url:b'bad'),'Public bytes differ')
        assert not (receipts/candidate.name).exists()
        assert m.verify_live(web,receipts,book,slug,host,candidate,sha,True,fetch)['status']=='LIVE_VERIFIED'
        assert (receipts/candidate.name/'receipt.json').read_bytes()==raw
        assert m.verify_live(web,receipts,book,slug,host,candidate,sha,True,fetch)['receipt_persisted']
        (current.resolve()/'book.pdf').write_bytes(b'corrupt'); reject(call,'Existing release differs')
    reject(lambda:m.execute(web,'capable','capable','capable.example','legacy',candidate,sha),'existing recurrent deployer')
    # Composed Capable keeps the existing owner's lock and naming convention.
    book=slug='capable'; host='capable.acorsica.org'
    site=web/slug; releases=site/'releases'; releases.mkdir(parents=True)
    old=releases/'legacy'; old.mkdir()
    (old/'book.pdf').write_bytes(b'durable')
    (old/'editions').mkdir(); (old/'editions/n0.pdf').write_bytes(b'frozen')
    (site/'current').symlink_to(old)
    data={'index.html':b'new','ressources/index.html':b'index','editions/n0.pdf':b'frozen'}
    for ext in ('html','pdf','epub'):
        data['book.'+ext]=data['candidate.'+ext]=('new '+ext).encode()
    resources={'ressources/index.html':m.metadata(data)['ressources/index.html']}
    payload=m.tree(m.metadata(data)); name='capable-work-'+payload
    data['candidate-deploy.json']=json.dumps({'schema':'capable.canonical-working-deploy.v2',
        'release':name,'payload_tree_sha256':payload,'resource_files':resources}).encode()
    c=root/name; (c/'site').mkdir(parents=True)
    for n,b in data.items():
        p=c/'site'/n; p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(b)
    meta=m.metadata(data)
    r={'schema':'living-book.resource-release/v1','book_id':book,'canonical_host':host,
       'status':'working-non-frozen','outcome':'RELEASE_PREPARED',
       'deployment_owner':'capable canonical working deployer','release':name,
       'tree_sha256':m.tree(meta),'base_tree_sha256':m.tree(m.inventory(old)),
       'payload_tree_sha256':payload,'resource_files':resources,'files':meta,
       'working_files':{n:meta[n] for n in ('book.html','book.pdf','book.epub')}}
    raw=json.dumps(r).encode(); (c/'receipt.json').write_bytes(raw); sha=m.digest(raw)
    assert m.execute_capable_owner(web,'legacy',c,sha)['activation_needed']
    reject(lambda:m.check_current(site,releases,'legacy',{k:v for k,v in r.items() if k!='working_files'}),'undeclared working reader')
    reject(lambda:m.check_current(site,releases,'legacy',{**r,'files':{**meta,'candidate.pdf':m.metadata({'x':b'wrong'})['x']}}),'working reader routes differ')
    reject(lambda:m.check_current(site,releases,'legacy',{**r,'working_files':{'book.pdf':meta['book.pdf']}}),'working reader routes differ')
    reject(lambda:m.check_current(site,releases,'legacy',{**r,'files':{**meta,'editions/n0.pdf':m.metadata({'x':b'changed'})['x']}}),'changes frozen editions')
    reject(lambda:m.execute(web,book,slug,host,'legacy',c,sha,True),'existing recurrent deployer')
    reject(lambda:m.execute_capable_owner(web,'wrong',c,sha,True),'Current changed')
    assert m.execute_capable_owner(web,'legacy',c,sha,True)['status']=='ACTIVATED_VERIFIED'
    assert (site/'.capable-working-deploy.lock').is_file()
    assert not (site/'.living-book-deploy.lock').exists()
    assert m.execute_capable_owner(web,'legacy',c,sha,True)['status']=='CURRENT_VERIFIED'
    assert m.verify_live(web,receipts,book,slug,host,c,sha,True,
        lambda url:data[url.split(host+'/',1)[1]])['status']=='LIVE_VERIFIED'
    assert (old/'book.pdf').read_bytes()==b'durable'
print('LIVING_BOOK_ACTIVATION_TEST_PASS')

with tempfile.TemporaryDirectory(prefix='lbf-initial-test-') as td:
    root=Path(td); web=root/'www'; web.mkdir()
    book=slug='new-book'; host='new-book.example'
    data={'index.html':b'new','book.html':b'working'}
    meta=m.metadata(data); tree=m.tree(meta); name=book+'-site-'+tree
    c=root/name; (c/'site').mkdir(parents=True)
    for n,b in data.items(): (c/'site'/n).write_bytes(b)
    r={'schema':m.INITIAL_SCHEMA,'book_id':book,'canonical_host':host,
       'status':'working-non-frozen','outcome':'RELEASE_PREPARED','release':name,
       'corpus_revision':'a'*40,'base_tree_sha256':m.tree({}),'tree_sha256':tree,'files':meta}
    raw=json.dumps(r).encode(); (c/'receipt.json').write_bytes(raw); sha=m.digest(raw)
    def initial(apply=False,old=m.ABSENT):
        return m.execute(web,book,slug,host,old,c,sha,apply)
    reject(lambda:initial(old='legacy'),'explicit absent current')
    assert initial()['status']=='PRECHECK_PASS' and not (web/slug).exists()
    assert initial(True)['status']=='ACTIVATED_VERIFIED'
    assert initial(True)['status']=='CURRENT_VERIFIED'
    assert m.verify_live(web,root,book,slug,host,c,sha,False,lambda url:data[url.split(host+'/',1)[1]])['status']=='LIVE_VERIFIED'
    site=web/slug; old=site/'releases'/'other';old.mkdir()
    (site/'current').unlink(); (site/'current').symlink_to(old)
    reject(initial,'Competing initial site')
print('LIVING_BOOK_INITIAL_ACTIVATION_TEST_PASS')
