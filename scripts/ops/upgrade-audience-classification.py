#!/usr/bin/env python3
"""Migrate the enrolled audience snippets to fixed pre-persistence classes.
Dry-run by default; --apply is owner-operated. No log or enrollment rewrite.
"""
import argparse
import hashlib
import importlib.util
import os
from pathlib import Path
import tempfile

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('enrollment',HERE/'enable-living-book-audience.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
ROOT=HERE.parents[1]
OLD={
 '00-living-book-audience.caddy':('living-book-audience.caddy','92799773a982f2ae745a166c3ba02980e38ed91a95bdd77c9107ff93f8a5d63e'),
 '00-public-surface-audience.caddy':('public-surface-audience.caddy','56495d5120c5a791175dd6af31318ce63f60202bbee4c2b7a0ac181cdb17afaf'),
}

def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('--apply',action='store_true');a=p.parse_args()
 if os.uname().nodename.split('.')[0]!='fracta2':raise ValueError('wrong_node')
 if a.apply and os.geteuid()!=0:raise ValueError('owner_sudo_required')
 source=ROOT/'templates/fracta2-public-edge';edge=m.EDGE;main=Path('/etc/caddy/Caddyfile')
 common=edge/m.CLASS_NAME;new_common=m.CLASS_SOURCE.read_bytes();changes={}
 if common.is_symlink():raise ValueError('unexpected_symlink')
 if common.exists() and common.read_bytes()!=new_common:raise ValueError('unexpected_common_profile')
 if not common.exists():changes[common]=(None,new_common)
 for name,(template,digest) in OLD.items():
  target=edge/name
  if target.is_symlink():raise ValueError('unexpected_symlink')
  if not target.exists():continue
  old=target.read_bytes();new=(source/template).read_bytes()
  if old==new:continue
  if hashlib.sha256(old).hexdigest()!=digest:raise ValueError('unrecognized_live_profile:'+name)
  changes[target]=(old,new)
 if not any((edge/name).exists() for name in OLD):raise ValueError('no_enrolled_profile')
 with tempfile.TemporaryDirectory(prefix='audience-upgrade-') as td:
  staging=Path(td)/'edge';staging.mkdir()
  for f in edge.glob('*.caddy'):(staging/f.name).write_bytes(f.read_bytes())
  for target,(_,new) in changes.items():(staging/target.name).write_bytes(new)
  cfg=main.read_text();needle='import '+str(edge)+'/*.caddy'
  if cfg.count(needle)!=1:raise ValueError('unexpected_edge_import')
  staged=Path(td)/'Caddyfile';staged.write_text(cfg.replace(needle,'import '+str(staging)+'/*.caddy',1));m.run('caddy','adapt','--config',str(staged),'--adapter','caddyfile',quiet=True)
 print('PLAN:',', '.join(f.name for f in changes) or 'already current',flush=True)
 if not a.apply:print('DRY-RUN: nothing changed');return
 if not changes:print('PASS: already current');return
 # Recheck shared state before any live write. Restore only our own changes if
 # validation/reload fails. Existing site routes, log files and enrollments stay.
 for f,(old,_) in changes.items():
  if (f.read_bytes() if f.exists() else None)!=old:raise ValueError('profile_advanced:'+f.name)
 written=[]
 try:
  for f,(old,new) in changes.items():m.atomic(f,new);written.append(f)
  m.run('caddy','validate','--config',str(main),'--adapter','caddyfile');m.run('systemctl','reload','caddy')
 except Exception:
  for f in reversed(written):
   old,new=changes[f]
   if f.read_bytes()!=new:raise ValueError('profile_changed_during_rollback:'+f.name)
   if old is None:f.unlink()
   else:m.atomic(f,old)
  m.run('systemctl','reload','caddy');raise
 print('PASS: audience classes active; existing logs preserved')

if __name__=='__main__':main()
