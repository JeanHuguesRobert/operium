#!/usr/bin/env python3
"""Submit a prepared, public candidate directly from the publication inbox."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import stat

INBOX = Path('/var/lib/cogentia-publication/inbox')
RECEIPTS = Path('/var/lib/cogentia/state/living-book-resource-receipts')
SOCKET = '/run/cogentia-super/broker.sock'


def sibling(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+'.py'))
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m


def main():
    a=argparse.ArgumentParser(description=__doc__)
    a.add_argument('--book',required=True)
    a.add_argument('--release',required=True)
    a.add_argument('--expected-current',required=True)
    a.add_argument('--receipt-sha256',required=True)
    p=a.parse_args()
    owner=sibling('publish-living-book-owner')
    r={'op':'living-book.publish','book_id':p.book,'release':p.release,
       'expected_current':p.expected_current,'receipt_sha256':p.receipt_sha256}
    if not owner.request_valid(r):raise ValueError('Invalid publication request')
    candidate=INBOX/p.release
    kernel=sibling('activate-living-book-release')
    fd=kernel.directory_fd(candidate)
    try:host=json.loads(kernel.read_file(fd,'receipt.json'))['canonical_host']
    finally:os.close(fd)
    if not isinstance(host,str) or not owner.HOST.fullmatch(host):raise ValueError('Invalid candidate host')
    _,raw,_=kernel.candidate(candidate,p.book,host,p.receipt_sha256,composed=(p.book=='capable'))
    if {x.name for x in candidate.iterdir()}!={'site','receipt.json'}:raise ValueError('Unexpected candidate entries')
    # Only the already-public candidate is shared with the existing site owner.
    # The setgid inbox supplies www-data group ownership without granting sudo.
    for f in [candidate,*candidate.rglob('*')]:
        st=f.lstat()
        if st.st_uid!=os.geteuid() or st.st_gid!=INBOX.stat().st_gid or not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)):
            raise ValueError('Unexpected candidate owner or file type')
        f.chmod(0o2750 if stat.S_ISDIR(st.st_mode) else 0o640)
    identity=candidate.stat()
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(145);conn.connect(SOCKET);conn.sendall((json.dumps(r)+'\n').encode())
        with conn.makefile('rb') as reply:answer=json.loads(reply.readline(65536))
    print(json.dumps(answer,ensure_ascii=False,sort_keys=True),flush=True)
    if answer.get('ok') is not True:raise SystemExit(1)
    live=answer.get('live',{})
    if (live.get('status')!='LIVE_VERIFIED' or live.get('receipt_persisted') is not True
            or any(live.get(k)!=r[k] for k in ('book_id','release','receipt_sha256'))):
        raise ValueError('Unexpected publication receipt')
    durable=RECEIPTS/p.release/'receipt.json'
    if durable.read_bytes()!=raw or hashlib.sha256(raw).hexdigest()!=p.receipt_sha256:
        raise ValueError('Durable publication receipt differs')
    now=candidate.lstat()
    if (now.st_dev,now.st_ino)!=(identity.st_dev,identity.st_ino):
        raise ValueError('Candidate changed since publication')
    if (candidate/'receipt.json').read_bytes()!=raw:raise ValueError('Candidate receipt changed')
    kernel.candidate(candidate,p.book,host,p.receipt_sha256,composed=(p.book=='capable'))
    shutil.rmtree(candidate)
    print('STAGING_CLEANED')


if __name__=='__main__':main()
