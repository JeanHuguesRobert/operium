#!/usr/bin/env python3
"""Owner-operated enrollment of a declared public surface or static Living Book.
No new site, service, authority, or modification of an immutable release.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT=Path('/srv/cogentia/repos/operium')
PROFILES=ROOT.parent/'barons-Mariani/scripts/ops/living-book-publication-profiles.json'
EDGE=Path('/etc/caddy/fracta2-edge-https')
ENROLL=Path('/etc/caddy/living-book-audience.d')
LOGS=Path('/var/log/caddy/living-book-audience')
SNIPPET='living-book-audience.caddy'
# Caddy expands snippets in lexical glob order, not after parsing all files.
INSTALLED_SNIPPET='00-living-book-audience.caddy'
CLASS_NAME='00-00-audience-request-class.caddy'
CLASS_SOURCE=Path(__file__).resolve().parents[2]/'templates/fracta2-public-edge/audience-request-class.caddy'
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

def plan_surface(id,profile,edge=EDGE):
    if not SLUG.fullmatch(id) or profile.get('audience')!='exact-page':raise ValueError('invalid_surface')
    url=urlsplit(profile['canonical_url']);host=url.hostname;route=url.path
    valid_route = route == '/' or bool(re.fullmatch(r'/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*', route))
    if url.scheme!='https' or not HOST.fullmatch(host or '') or url.netloc!=host or url.query or url.fragment or not valid_route:raise ValueError('invalid_surface_url')
    fragment=profile['edge_fragment'];vhost=profile['vhost']
    if not re.fullmatch(r'[a-z0-9-]+\.caddy',fragment) or not re.fullmatch(r'https://[a-z0-9.-]+(?:, https://[a-z0-9.-]+)*',vhost) or 'https://'+host not in vhost.split(', '):raise ValueError('invalid_surface_vhost')
    target=edge/fragment
    if target.is_symlink():raise ValueError('unexpected_edge_symlink')
    old=target.read_bytes();s=old.decode();opening=vhost+' {';audience_path='/audience.json' if route=='/' else route.rstrip('/')+'/audience.json';line='    import public_surface_audience '+id+' '+host+' '+route+' '+audience_path
    if s.count(opening)!=1:raise ValueError('unsupported_existing_vhost')
    if line in s:return host,route,target,old,old
    if re.search(r'^\s*(?:log|skip_log|log_skip|import)\b',s,re.M):raise ValueError('existing_audience_or_custom_logging')
    if re.search(r'^\s*[^#\n]*(?:/robots\.txt|/sitemap\.xml)',s,re.M):raise ValueError('existing_discovery_routes')
    return host,route,target,old,s.replace(opening,opening+'\n'+line,1).encode()


def reload_caddy():
    run('caddy','reload','--config','/etc/caddy/Caddyfile','--force')

def qualify_imports(source,target,new,edge=EDGE,main=Path('/etc/caddy/Caddyfile'),snippet_name=None):
    with tempfile.TemporaryDirectory(prefix='audience-caddy-') as td:
        staging=Path(td)/'edge';staging.mkdir()
        for p in edge.glob('*.caddy'):
            (staging/p.name).write_bytes(p.read_bytes())
        (staging/CLASS_NAME).write_bytes(CLASS_SOURCE.read_bytes())
        (staging/(snippet_name or INSTALLED_SNIPPET)).write_bytes(source)
        (staging/target.name).write_bytes(new)
        config=main.read_text()
        old='import '+str(edge)+'/*.caddy'
        if config.count(old)!=1:raise ValueError('unexpected_edge_import')
        local=Path(td)/'Caddyfile';local.write_text(config.replace(old,'import '+str(staging)+'/*.caddy',1))
        run('caddy','adapt','--config',str(local),'--adapter','caddyfile',quiet=True)

def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('book');a.add_argument('--apply',action='store_true');args=a.parse_args()
    if os.uname().nodename.split('.')[0]!='fracta2':raise ValueError('wrong_node')
    surfaces=json.loads((ROOT/'profiles/public-web.json').read_text()).get('surfaces',{})
    if args.book in surfaces:
        host,route,target,old,new=plan_surface(args.book,surfaces[args.book])
        snippet='public-surface-audience.caddy';installed='00-public-surface-audience.caddy'
        enrollment={'schema':'public-surface.audience-enrollment/v1','surface_id':args.book,'canonical_host':host,'canonical_path':route}
    else:
        host,target,old,new=plan(args.book)
        snippet=SNIPPET;installed=INSTALLED_SNIPPET
        enrollment={'schema':'living-book.audience-enrollment/v1','book_id':args.book,'canonical_host':host}
    source=(ROOT/'templates/fracta2-public-edge'/snippet).read_bytes();shared=EDGE/installed
    record=ENROLL/(args.book+'.json');data=(json.dumps(enrollment)+'\n').encode()
    if any(p.is_symlink() for p in (shared,record,ENROLL,LOGS,LOGS/args.book)):raise ValueError('unexpected_enrollment_symlink')
    common=EDGE/CLASS_NAME;common_data=CLASS_SOURCE.read_bytes()
    if common.is_symlink():raise ValueError('common_class_profile_symlink')
    if shared.is_symlink():raise ValueError('shared_profile_symlink')
    if record.is_symlink():raise ValueError('enrollment_symlink')
    print('PLAN:',host,'category-only log and exact JSON route; existing reader preserved',flush=True)
    # Exercise the actual wildcard import order, not a concatenated snippet.
    # Use copies of the live fragments; no privileged or live writes here.
    qualify_imports(source,target,new,snippet_name=installed)
    if not args.apply:print('DRY-RUN: nothing changed');return
    if os.geteuid()!=0:raise ValueError('owner_sudo_required')
    run('install','-d','-m','0755','-o','root','-g','root',str(ENROLL),str(LOGS))
    run('install','-d','-m','2750','-o','caddy','-g','ubuntu',str(LOGS/args.book))
    logfile=LOGS/args.book/'access.jsonl'
    if not logfile.exists():
        run('install','-m','0644','-o','caddy','-g','ubuntu','/dev/null',str(logfile))
    else:
        run('chown','caddy:ubuntu',str(logfile))
        run('chmod','0644',str(logfile))
    old_shared=shared.read_bytes() if shared.exists() else None
    old_common=common.read_bytes() if common.exists() else None
    old_record=record.read_bytes() if record.exists() else None
    try:
        if old_common != common_data:atomic(common,common_data)
        if old_shared != source:atomic(shared,source)
        if old!=new:atomic(target,new)
        run('caddy','validate','--config','/etc/caddy/Caddyfile','--adapter','caddyfile')
        reload_caddy()
    except Exception:
        if old!=new:atomic(target,old)
        if old_shared is None: shared.unlink(missing_ok=True)
        else: atomic(shared,old_shared)
        if old_common is None: common.unlink(missing_ok=True)
        else: atomic(common,old_common)
        reload_caddy()
        raise
    if old_record != data: atomic(record,data)
    print('PASS: public audience enrollment active; ONA publishes observation independently')

if __name__=='__main__':main()
