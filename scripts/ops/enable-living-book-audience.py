#!/usr/bin/env python3
"""Owner-operated enrollment of one existing static Living Book vhost.
No new site, service, authority, or modification of an immutable release.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT=Path('/srv/cogentia/repos/operium')
PROFILES=ROOT.parent/'barons-Mariani/scripts/ops/living-book-publication-profiles.json'
EDGE=Path('/etc/caddy/fracta2-edge-https')
ENROLL=Path('/etc/caddy/living-book-audience.d')
LOGS=Path('/var/log/caddy/living-book-audience')
SNIPPET='living-book-audience.caddy'
# Caddy expands snippets in lexical glob order, not after parsing all files.
INSTALLED_SNIPPET='00-living-book-audience.caddy'
SLUG=re.compile(r'[a-z0-9][a-z0-9-]{0,80}')
HOST=re.compile(r'[a-z0-9][a-z0-9.-]*\.[a-z]{2,}')

def run(*args,quiet=False):
    subprocess.run(args,check=True,timeout=30,stdout=subprocess.DEVNULL if quiet else None)

def atomic(p,data):
    fd,name=tempfile.mkstemp(dir=p.parent,prefix='.'+p.name+'-')
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(data);f.flush();os.fsync(f.fileno());os.fchmod(f.fileno(),0o644)
        os.replace(name,p)
    finally:
        if os.path.exists(name):os.unlink(name)

def plan(book,profiles=PROFILES,edge=EDGE):
    if not SLUG.fullmatch(book):raise ValueError('invalid_book_id')
    table=json.loads(profiles.read_text())
    if table.get('schema')!='living-book.publication-profiles/v1':raise ValueError('invalid_publication_profiles')
    p=table['books'][book];host=p['canonical_host'];slug=p['origin_slug']
    if not HOST.fullmatch(host) or not SLUG.fullmatch(slug):raise ValueError('invalid_book_profile')
    target=edge/(slug+'-tls.caddy')
    if target.is_symlink():raise ValueError('unexpected_edge_symlink')
    old=target.read_bytes();s=old.decode();opening='https://'+host+' {';line='    import living_book_audience '+book
    if s.count(opening)!=1 or s.count('root * /srv/www/'+slug+'/current')!=1 or s.count('file_server')!=1:raise ValueError('unsupported_existing_vhost')
    if line in s:return host,target,old,old
    if re.search(r'^\s*(?:log|handle|import)\b',s,re.M):raise ValueError('existing_custom_edge_behavior')
    new=s.replace(opening,opening+'\n'+line,1).encode()
    return host,target,old,new

def qualify_imports(source,target,new,edge=EDGE,main=Path('/etc/caddy/Caddyfile')):
    with tempfile.TemporaryDirectory(prefix='audience-caddy-') as td:
        staging=Path(td)/'edge';staging.mkdir()
        for p in edge.glob('*.caddy'):
            (staging/p.name).write_bytes(p.read_bytes())
        (staging/INSTALLED_SNIPPET).write_bytes(source)
        (staging/target.name).write_bytes(new)
        config=main.read_text()
        old='import '+str(edge)+'/*.caddy'
        if config.count(old)!=1:raise ValueError('unexpected_edge_import')
        local=Path(td)/'Caddyfile';local.write_text(config.replace(old,'import '+str(staging)+'/*.caddy',1))
        run('caddy','adapt','--config',str(local),'--adapter','caddyfile',quiet=True)

def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('book');a.add_argument('--apply',action='store_true');args=a.parse_args()
    if os.uname().nodename.split('.')[0]!='fracta2':raise ValueError('wrong_node')
    host,target,old,new=plan(args.book)
    source=(ROOT/'templates/fracta2-public-edge'/SNIPPET).read_bytes();shared=EDGE/INSTALLED_SNIPPET
    record=ENROLL/(args.book+'.json');data=(json.dumps({'schema':'living-book.audience-enrollment/v1','book_id':args.book,'canonical_host':host})+'\n').encode()
    if any(p.is_symlink() for p in (shared,record,ENROLL,LOGS,LOGS/args.book)):raise ValueError('unexpected_enrollment_symlink')
    if shared.exists() and shared.read_bytes()!=source:raise ValueError('shared_profile_differs')
    if record.exists() and record.read_bytes()!=data:raise ValueError('enrollment_differs')
    print('PLAN:',host,'category-only log and exact JSON route; existing reader preserved',flush=True)
    # Exercise the actual wildcard import order, not a concatenated snippet.
    # Use copies of the live fragments; no privileged or live writes here.
    qualify_imports(source,target,new)
    if not args.apply:print('DRY-RUN: nothing changed');return
    if os.geteuid()!=0:raise ValueError('owner_sudo_required')
    run('install','-d','-m','0755','-o','root','-g','root',str(ENROLL),str(LOGS))
    run('install','-d','-m','2750','-o','caddy','-g','ubuntu',str(LOGS/args.book))
    old_shared=shared.exists()
    try:
        if not old_shared:atomic(shared,source)
        if old!=new:atomic(target,new)
        run('caddy','validate','--config','/etc/caddy/Caddyfile','--adapter','caddyfile')
        run('systemctl','reload','caddy')
    except Exception:
        if old!=new:atomic(target,old)
        if not old_shared:shared.unlink(missing_ok=True)
        run('systemctl','reload','caddy')
        raise
    if not record.exists():atomic(record,data)
    print('PASS: Living Book edge enrollment active; ONA publishes observation independently')

if __name__=='__main__':main()
