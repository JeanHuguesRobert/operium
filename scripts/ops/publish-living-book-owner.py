#!/usr/bin/env python3
"""Fixed-function owner delegation, invoked only by the protected broker.

The caller supplies an identity and digest, not a command, filesystem path,
host, uid, or authority. All content reads and writes run as ordinary users.
"""
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import fcntl

BASE = Path('/usr/local/libexec/cogentia-super')
POLICY = Path('/var/lib/cogentia-super/living-book-publication-policy.json')
INBOX = Path('/var/lib/cogentia-publication/inbox')
LOCK = POLICY.with_suffix('.lock')
KERNEL = BASE/'activate-living-book-release.py'
PYTHON = '/usr/bin/python3'
SLUG = re.compile(r'[a-z0-9][a-z0-9-]{0,80}\Z')
SHA = re.compile(r'[0-9a-f]{64}\Z')
CURRENT = re.compile(r'[a-z0-9][a-z0-9._-]{0,160}\Z')
FIELDS = {'op','book_id','release','expected_current','receipt_sha256'}
HOST = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\Z')


def protected(path, directory=False, private=False):
    st = path.lstat()
    return ((stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode))
            and st.st_uid == 0 and not st.st_mode & (0o077 if private else 0o022))


def request_valid(r):
    return (isinstance(r,dict) and set(r)==FIELDS and r['op']=='living-book.publish'
            and all(isinstance(v,str) for v in r.values())
            and bool(SLUG.fullmatch(r['book_id'])) and bool(SHA.fullmatch(r['receipt_sha256']))
            and bool(CURRENT.fullmatch(r['expected_current']))
            and bool(re.fullmatch(('capable-work-' if r['book_id']=='capable' else re.escape(r['book_id'])+'-resources-')+r'[0-9a-f]{64}',r['release'])))


def policy_valid(p,gid):
    if not (isinstance(p,dict) and set(p)=={'schema','enabled','target','authority','socket_gid','books'}
            and p['schema']=='cogentia.living-book-publication.owner-policy/v1'
            and p['enabled'] is True and p['target']=='node:fracta2'
            and p['authority']=='node-owner-local-role' and p['socket_gid']==gid
            and isinstance(gid,int) and gid>0 and isinstance(p['books'],dict) and p['books']):
        return False
    slugs,hosts=set(),set()
    for b,d in p['books'].items():
        if not (isinstance(b,str) and SLUG.fullmatch(b) and isinstance(d,dict)
                and all(isinstance(v,str) for v in d.values())):
            return False
        if b=='capable':
            if d!={'origin_slug':'capable','canonical_host':'capable.acorsica.org',
                   'composition_adapter':'prepare-capable-composed-release'}:return False
        elif (set(d)!={'origin_slug','canonical_host'} or not SLUG.fullmatch(d['origin_slug'])
              or d['origin_slug']=='capable' or not HOST.fullmatch(d['canonical_host'])):
            return False
        if d['origin_slug'] in slugs or d['canonical_host'] in hosts:return False
        slugs.add(d['origin_slug']);hosts.add(d['canonical_host'])
    return True


def fail(error,stage='not_dispatched'):
    return {'ok':False,'error':error,'effect_state':stage}


def publish(r, read_policy, run):
    if not request_valid(r):return fail('invalid_publication_request')
    descriptor=read_policy(r['book_id'])
    if not descriptor:return fail('owner_publication_delegation_required')
    slug,host=descriptor['origin_slug'],descriptor['canonical_host']
    args=['--book',r['book_id'],'--origin-slug',slug,'--host',host,
          '--expected-current',r['expected_current'],'--candidate',str(INBOX/r['release']),
          '--receipt-sha256',r['receipt_sha256']]
    if descriptor.get('composition_adapter'):
        args+=['--composition-adapter',descriptor['composition_adapter']]
    stage='not_dispatched'
    try:
        # The digest and bytes must first be readable and valid as the requester.
        pre=run('ubuntu','--check',args)
        if pre.get('status')!='PRECHECK_PASS':return fail('publication_precheck_failed')
        if read_policy(r['book_id'])!=descriptor:return fail('owner_publication_delegation_required')
        stage='activation_dispatched'
        act=run('www-data','--activate',args)
        if act.get('status') not in ('ACTIVATED_VERIFIED','CURRENT_VERIFIED'):
            return fail('publication_activation_unverified',stage)
        stage='activated_unverified'
        live=run('ubuntu','--verify-live',args+['--persist-receipt'])
        if live.get('status')!='LIVE_VERIFIED' or live.get('receipt_persisted') is not True:
            return fail('publication_live_unverified',stage)
        if any(live.get(k)!=r[k] for k in ('book_id','release','receipt_sha256')):
            return fail('publication_receipt_mismatch',stage)
        return {'ok':True,'effect_state':'verified','authority':'node-owner-local-role',
                'activation':act,'live':live}
    except (OSError,ValueError,subprocess.SubprocessError):
        return fail('publication_worker_failed',stage)


def run_worker(name,mode,args):
    user=pwd.getpwnam(name)
    # No inherited shell, privileged file reads, or user-provided executable.
    result=subprocess.run([PYTHON,'-I',str(KERNEL),mode,*args],
                          user=user.pw_uid,group=user.pw_gid,extra_groups=[],
                          cwd='/',env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'},
                          capture_output=True,text=True,timeout=85 if mode=='--verify-live' else 20,
                          check=True)
    return json.loads(result.stdout)


def main():
    if os.geteuid()!=0 or not protected(BASE,True) or not protected(KERNEL) or not protected(Path(__file__)):
        return fail('protected_publication_executor_required')
    try:
        r=json.loads(sys.argv[1])
    except (IndexError,ValueError):return fail('invalid_publication_request')
    if not request_valid(r):return fail('invalid_publication_request')
    def read_policy(book):
        try:
            if not protected(POLICY.parent,True,True) or not protected(POLICY,private=True):return False
            p=json.loads(POLICY.read_bytes())
            return p['books'].get(book) if policy_valid(p,pwd.getpwnam('ubuntu').pw_gid) else None
        except (OSError,ValueError,TypeError):return False
    if not read_policy(r['book_id']):return fail('owner_publication_delegation_required')
    # Only one publication worker at a time; the kernel also locks each site.
    fd=os.open(LOCK,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'r+b') as lock:
        st=os.fstat(lock.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_mode & 0o077:
            return fail('invalid_publication_lock')
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:return fail('publication_busy')
        if not protected(INBOX.parent,True):return fail('unprotected_publication_inbox')
        st=INBOX.lstat()
        if (not stat.S_ISDIR(st.st_mode) or st.st_uid!=pwd.getpwnam('ubuntu').pw_uid
                or st.st_gid!=pwd.getpwnam('www-data').pw_gid or stat.S_IMODE(st.st_mode)!=0o2750):
            return fail('unprotected_publication_inbox')
        return publish(r,read_policy,run_worker)


if __name__=='__main__':
    print(json.dumps(main(),sort_keys=True))
