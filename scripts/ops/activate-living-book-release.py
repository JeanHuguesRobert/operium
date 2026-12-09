#!/usr/bin/env python3
"""Activate an exact static Living Book release as the existing site owner.

The caller's governed effect authorizes book/origin/host, expected current,
receipt digest and candidate path. This program is not an authorization issuer.
No code from the candidate is executed; no DNS, Caddy or privilege changes.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
from urllib.parse import quote
from urllib.request import Request, urlopen

WEBROOT = Path('/srv/www')
RECEIPTS = Path('/var/lib/cogentia/state/living-book-resource-receipts')
SLUG = re.compile(r'[a-z0-9][a-z0-9-]*\Z')
HOST = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\Z')
SHA = re.compile(r'[a-f0-9]{64}\Z')
RELEASE = re.compile(r'[a-z0-9][a-z0-9._-]*\Z')


def digest(data): return hashlib.sha256(data).hexdigest()


def tree(files):
    return digest((json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(',', ':'))+'\n').encode())


def unique(items):
    result = {}
    for key, value in items:
        if key in result: raise ValueError('Duplicate receipt key')
        result[key] = value
    return result


def path_parts(name):
    if not isinstance(name, str) or '\\' in name or ':' in name or any(x in ('', '.', '..') for x in name.split('/')):
        raise ValueError('Unsafe relative path')
    if any(ord(x) < 32 or ord(x) == 127 for x in name): raise ValueError('Unsafe relative path')
    return name.split('/')


def directory_fd(path):
    # Walk from / without following any symlink, including parent components.
    if not path.is_absolute(): raise ValueError('Expected absolute directory')
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in path.parts[1:]:
            if part in ('.','..'): raise ValueError('Unsafe directory')
            nextfd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd); fd = nextfd
        return fd
    except BaseException:
        os.close(fd); raise


def read_file(fd, name):
    parts = path_parts(name); parent = os.dup(fd)
    try:
        for part in parts[:-1]:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            os.close(parent); parent = nxt
        f = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(f, 'rb') as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode): raise ValueError('Not a regular file')
            return stream.read()
    finally: os.close(parent)


def snapshot(fd, prefix=''):
    files = {}
    for name in sorted(os.listdir(fd)):
        path_parts(name)
        rel = prefix+name
        mode = os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode
        if stat.S_ISDIR(mode):
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            try: files.update(snapshot(child, rel+'/'))
            finally: os.close(child)
        elif stat.S_ISREG(mode): files[rel] = read_file(fd, name)
        else: raise ValueError('Nonregular release entry: '+rel)
    return files


def metadata(files): return {n: {'sha256':digest(b), 'size':len(b)} for n,b in files.items()}


def inventory(path):
    fd = directory_fd(path)
    try: return metadata(snapshot(fd))
    finally: os.close(fd)


def candidate(path, book, host, receipt_sha):
    if not SHA.fullmatch(receipt_sha): raise ValueError('Expected exact receipt SHA-256')
    fd = directory_fd(path)
    try:
        raw = read_file(fd, 'receipt.json')
        if digest(raw) != receipt_sha: raise ValueError('Receipt digest mismatch')
        r = json.loads(raw, object_pairs_hook=unique)
        if (r.get('schema'), r.get('book_id'), r.get('canonical_host'), r.get('status'), r.get('outcome')) != ('living-book.resource-release/v1',book,host,'working-non-frozen','RELEASE_PREPARED'):
            raise ValueError('Receipt identity or state mismatch')
        wanted = r.get('tree_sha256',''); base = r.get('base_tree_sha256','')
        if not SHA.fullmatch(wanted) or not SHA.fullmatch(base) or r.get('release') != book+'-resources-'+wanted or path.name != r['release']:
            raise ValueError('Release identity mismatch')
        sitefd = os.open('site', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        try: files = snapshot(sitefd)
        finally: os.close(sitefd)
        if not files or metadata(files) != r['files'] or tree(r['files']) != wanted:
            raise ValueError('Candidate bytes differ from receipt')
        return r, raw, files
    finally: os.close(fd)


def site_directory(webroot, slug, owner_required):
    site = webroot/slug; releases = site/'releases'
    for p in (webroot, site, releases):
        if p.is_symlink() or not p.is_dir() or p.stat().st_mode & 0o022:
            raise ValueError('Unexpected site directory: '+str(p))
    if site.stat().st_uid != releases.stat().st_uid:
        raise ValueError('Site and release owners differ')
    if owner_required and site.stat().st_uid != os.geteuid():
        raise ValueError('Activation must run as existing site owner')
    return site, releases


def check_current(site, releases, old, r):
    current = site/'current'; dest = releases/r['release']
    if not current.is_symlink(): raise ValueError('Missing current symlink')
    active = current.resolve(strict=True)
    if active.parent != releases or dest.is_symlink(): raise ValueError('Unexpected release path')
    if dest.exists() and inventory(dest) != r['files']: raise ValueError('Existing release differs')
    if active == dest: return False
    if active != releases/old or tree(inventory(active)) != r['base_tree_sha256']:
        raise ValueError('Current changed since preparation')
    return True


def execute(webroot, book, slug, host, old, path, receipt_sha, apply=False):
    if not SLUG.fullmatch(book) or not SLUG.fullmatch(slug) or not HOST.fullmatch(host) or not RELEASE.fullmatch(old) or old in ('.','..'):
        raise ValueError('Invalid deployment target')
    if book == 'capable' or slug == 'capable': raise ValueError('Capable is owned by its existing recurrent deployer; migrate that owner first')
    r, raw, files = candidate(path, book, host, receipt_sha)
    site, releases = site_directory(webroot, slug, apply)
    def result(status, needed):
        return {'book_id':book,'status':status,'release':r['release'],'tree_sha256':r['tree_sha256'],'receipt_sha256':receipt_sha,'activation_needed':needed,'files':len(files)}
    if not apply: return result('PRECHECK_PASS', check_current(site,releases,old,r))
    lockfd = os.open(site/'.living-book-deploy.lock', os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK, 0o600)
    with os.fdopen(lockfd,'r+b') as lock:
        st=os.fstat(lock.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid(): raise ValueError('Unexpected deployment lock')
        fcntl.flock(lock, fcntl.LOCK_EX)
        needed = check_current(site,releases,old,r)
        if not needed: return result('CURRENT_VERIFIED',False)
        dest = releases/r['release']
        if not dest.exists():
            stage = Path(tempfile.mkdtemp(prefix='.lbf-',dir=releases))
            try:
                for name,data in files.items():
                    target=stage/name; target.parent.mkdir(parents=True,exist_ok=True)
                    with target.open('xb') as f: f.write(data)
                    target.chmod(0o644)
                for p in stage.rglob('*'):
                    if p.is_dir(): p.chmod(0o755)
                stage.chmod(0o755)
                if inventory(stage) != r['files']: raise ValueError('Staging differs')
                stage.rename(dest)
            finally:
                if stage.exists(): shutil.rmtree(stage)
        if not check_current(site,releases,old,r): return result('CURRENT_VERIFIED',False)
        with tempfile.TemporaryDirectory(prefix='.lbf-pointer-',dir=site) as td:
            link=Path(td)/'current'; link.symlink_to(Path('releases')/dest.name)
            os.replace(link,site/'current')
        if (site/'current').resolve(strict=True)!=dest or inventory(dest)!=r['files']:
            raise ValueError('Activation verification failed')
        return result('ACTIVATED_VERIFIED',True)


def verify_live(webroot, receipts, book, slug, host, path, receipt_sha, persist=False, fetch=None):
    if not SLUG.fullmatch(book) or not SLUG.fullmatch(slug) or not HOST.fullmatch(host): raise ValueError('Invalid target')
    r, raw, files = candidate(path,book,host,receipt_sha)
    site,releases=site_directory(webroot,slug,False)
    if not (site/'current').is_symlink() or (site/'current').resolve(strict=True)!=releases/r['release'] or inventory(releases/r['release'])!=r['files']:
        raise ValueError('Active release differs')
    def public(url):
        with urlopen(Request(url,headers={'Accept-Encoding':'identity'}),timeout=15) as response:
            if response.status!=200 or response.geturl()!=url: raise ValueError('Unexpected public response: '+url)
            return response.read()
    for name,data in files.items():
        if (fetch or public)('https://'+host+'/'+quote(name,safe='/'))!=data: raise ValueError('Public bytes differ: '+name)
    if (site/'current').resolve(strict=True)!=releases/r['release']: raise ValueError('Current changed during verification')
    if persist:
        if os.geteuid()==0: raise ValueError('Persist detached receipt as ordinary receipt-store owner')
        dest=receipts/r['release']; dest.mkdir(mode=0o700,exist_ok=True)
        if dest.is_symlink() or dest.stat().st_uid!=os.geteuid() or dest.stat().st_mode & 0o022: raise ValueError('Unexpected receipt directory')
        target=dest/'receipt.json'
        if target.is_symlink(): raise ValueError('Unexpected receipt symlink')
        if target.exists():
            if target.read_bytes()!=raw: raise ValueError('Conflicting persistent receipt')
        else:
            with target.open('xb') as f: f.write(raw)
    return {'book_id':book,'status':'LIVE_VERIFIED','release':r['release'],'files':len(files),'receipt_sha256':receipt_sha,'receipt_persisted':persist}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--book',required=True); p.add_argument('--origin-slug',required=True); p.add_argument('--host',required=True)
    p.add_argument('--candidate',type=Path,required=True); p.add_argument('--receipt-sha256',required=True); p.add_argument('--expected-current')
    mode=p.add_mutually_exclusive_group(required=True); mode.add_argument('--check',action='store_true'); mode.add_argument('--activate',action='store_true'); mode.add_argument('--verify-live',action='store_true')
    p.add_argument('--persist-receipt',action='store_true'); a=p.parse_args()
    if a.persist_receipt and not a.verify_live: p.error('Receipt persistence requires live verification')
    if a.verify_live:
        result=verify_live(WEBROOT,RECEIPTS,a.book,a.origin_slug,a.host,a.candidate,a.receipt_sha256,a.persist_receipt)
    else:
        if not a.expected_current: p.error('--expected-current required')
        result=execute(WEBROOT,a.book,a.origin_slug,a.host,a.expected_current,a.candidate,a.receipt_sha256,a.activate)
    print(json.dumps(result,sort_keys=True))


if __name__=='__main__': main()
