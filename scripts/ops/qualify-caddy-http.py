#!/usr/bin/env python3
"""Read-only Caddy candidate qualification, with isolated static/proxy fixtures.

Usage: python3 -B scripts/ops/qualify-caddy-http.py /path/to/caddy
No package install, no TLS issuance, no live configuration load or reload.
The report separates the original two regressions from compressed validators.
"""
import argparse
import gzip
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from contextlib import ExitStack

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT.parent / 'cogentia/scripts/lib/http-representation.mjs'
BODY = b'0123456789abcdef' * 512


def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def request(p, path, encoding='identity', headers=None, method='GET', host=None):
    c = http.client.HTTPConnection('127.0.0.1', p, timeout=5)
    try:
        c.request(method, path, headers={'Accept-Encoding': encoding, **({'Host': host} if host else {}), **(headers or {})})
        r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read(65536)
    finally:
        c.close()


def stop(p):
    if p.poll() is None:
        p.terminate()
        try: p.wait(timeout=5)
        except subprocess.TimeoutExpired: p.kill(); p.wait()


def wait_for(p, process, path):
    for _ in range(60):
        if process.poll() is not None: raise RuntimeError('fixture_exited')
        try:
            if request(p, path)[0] == 200: return
        except OSError: pass
        time.sleep(.1)
    raise RuntimeError('fixture_unavailable')


def observe(p, path):
    s,h,b = request(p,path)
    gs,gh,gb = request(p,path,'gzip')
    tag=h.get('etag'); gz=gh.get('etag')
    decoded = gs==200 and gh.get('content-encoding')=='gzip' and gzip.decompress(gb)==BODY
    result={'identity_ok':s==200 and b==BODY, 'gzip_ok':decoded,
            'distinct_strong_etags':bool(tag and gz and tag!=gz and not tag.startswith('W/') and not gz.startswith('W/')),
            'vary_identity':'accept-encoding' in h.get('vary','').lower()}
    for enc in ['identity','gzip']:
        rs,rh,rb=request(p,path,enc,{'Range':'bytes=0-2047'})
        result['range_'+enc]={'status':rs,'wire_bytes':len(rb),'content_range':rh.get('content-range'),
            'valid':rs==206 and rh.get('content-encoding') in (None,'identity') and rb==BODY[:2048] and rh.get('content-range')=='bytes 0-2047/8192'}
    s304,h304,b304=request(p,path,'gzip',{'If-None-Match':gz or '"missing"'})
    sm,hm,bm=request(p,path,'gzip',{'If-Match':gz or '"missing"'})
    sc,hc,bc=request(p,path,'gzip',{'If-Match':tag or '"missing"'})
    result['gzip_revalidation']={'status':s304,'same_etag':h304.get('etag')==gz,'vary':'accept-encoding' in h304.get('vary','').lower(),'empty':not b304}
    result['gzip_if_match']={'status':sm,'same_etag':hm.get('etag')==gz}
    result['identity_tag_on_gzip_if_match']={'status':sc,'selected_gzip':hc.get('content-encoding')=='gzip'}
    result['original_regressions_pass']=all([result['identity_ok'],result['gzip_ok'],result['distinct_strong_etags'],result['range_identity']['valid'],result['range_gzip']['valid']])
    result['compressed_preconditions_pass']=s304==304 and h304.get('etag')==gz and result['gzip_revalidation']['vary'] and not b304 and sm==200 and hm.get('etag')==gz and not(sc==200 and hc.get('content-encoding')=='gzip')
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--config',type=Path,default=Path('/etc/caddy/Caddyfile'))
    args=parser.parse_args(); binary=str(args.binary.resolve())
    if not os.access(binary,os.X_OK): raise SystemExit('binary_not_executable')
    version=subprocess.check_output([binary,'version'],text=True,timeout=10).strip()
    adapted=subprocess.run([binary,'adapt','--config',str(args.config),'--adapter','caddyfile'],capture_output=True,timeout=20)
    config={'adapted':adapted.returncode==0}
    if config['adapted']:
        data=json.loads(adapted.stdout)
        config['http_servers']=len(data.get('apps',{}).get('http',{}).get('servers',{}))
        config['logs']=len(data.get('logging',{}).get('logs',{}))
    with tempfile.TemporaryDirectory(prefix='caddy-http-qualification-') as td, ExitStack() as stack:
        d=Path(td); files=d/'files';files.mkdir();(files/'doc.txt').write_bytes(BODY)
        origin,edge,surface_port,book_port=port(),port(),port(),port()
        if len({origin,edge,surface_port,book_port})!=4: raise RuntimeError('fixture_ports_collide')
        script=d/'origin.mjs';script.write_text('import http from "node:http";import fs from "node:fs";import {sendReadRepresentation} from '+json.dumps(HELPER.as_uri())+';const body=fs.readFileSync(process.argv[2]);http.createServer((req,res)=>sendReadRepresentation(req,res,body,{"Content-Type":"text/plain","Cache-Control":"no-cache"})).listen(Number(process.argv[3]),"127.0.0.1");')
        out=stack.enter_context((d/'origin.log').open('wb'))
        op=subprocess.Popen(['node',str(script),str(files/'doc.txt'),str(origin)],stdout=out,stderr=out);stack.callback(stop,op)
        wait_for(origin,op,'/')
        # Preserve the canonical production audience snippets, except storage paths.
        logdir=d/'logs';state=d/'state';state.mkdir();logdir.mkdir();(logdir/'surface').mkdir();(logdir/'book').mkdir()
        (state/'surface.json').write_text('{"fixture":true}');(state/'book.json').write_text('{"fixture":true}')
        def snippet(name):
            return (ROOT/'templates/fracta2-public-edge'/name).read_text().replace('/var/log/caddy/living-book-audience',str(logdir)).replace('/var/lib/cogentia/state/living-book-audience',str(state))
        cfile=d/'Caddyfile';cfile.write_text(' {\n admin off\n auto_https off\n}\n'+snippet('audience-request-class.caddy')+'\n'+snippet('public-surface-audience.caddy')+'\n'+snippet('living-book-audience.caddy')+f'\nhttp://127.0.0.1:{edge} {{\n bind 127.0.0.1\n encode zstd gzip\n handle /proxy {{\n reverse_proxy 127.0.0.1:{origin}\n }}\n handle {{\n root * {files}\n file_server\n }}\n}}\nhttp://:{surface_port} {{\n bind 127.0.0.1\n import public_surface_audience surface surface.example /ops/dashboard\n handle {{\n respond "fixture"\n }}\n}}\nhttp://:{book_port} {{\n bind 127.0.0.1\n import living_book_audience book\n handle {{\n root * {files}\n file_server\n }}\n}}\n')
        out=stack.enter_context((d/'edge.log').open('wb'))
        cp=subprocess.Popen([binary,'run','--config',str(cfile),'--adapter','caddyfile'],env={**os.environ,'XDG_DATA_HOME':str(d/'data'),'XDG_CONFIG_HOME':str(d/'config')},stdout=out,stderr=out);stack.callback(stop,cp)
        wait_for(edge,cp,'/doc.txt')
        results={path:observe(edge,path) for path in ['/doc.txt','/proxy']}
        # Use the same filter and exact route contracts as production; never print raw logs.
        secret={'Authorization':'Bearer PRIVATE_TEST','Cookie':'private=PRIVATE_TEST'}
        assert request(surface_port,'/ops/dashboard?secret=PRIVATE_TEST',headers=secret,host='surface.example')[0]==200
        assert request(surface_port,'/ops/status',headers=secret,host='surface.example')[0]==200
        assert request(surface_port,'/ops/dashboard',method='HEAD',host='surface.example')[0]==200
        assert request(surface_port,'/ops/dashboard/audience.json',host='surface.example')[0]==200
        assert request(surface_port,'/sitemap.xml',host='surface.example')[0]==200
        assert request(book_port,'/doc.txt?secret=PRIVATE_TEST',headers=secret,host='book.example')[0]==200
        assert request(book_port,'/.well-known/living-book-audience.json',host='book.example')[0]==200
        stop(cp)
        surf=(logdir/'surface/access.jsonl').read_text();book=(logdir/'book/access.jsonl').read_text()
        rows=[json.loads(line) for line in surf.splitlines()];books=[json.loads(line) for line in book.splitlines()]
        allrows=rows+books
        privacy=all(not any(k in r.get('request',{}) for k in ['remote_ip','remote_port','client_ip','headers','tls']) and 'resp_headers' not in r and 'user_id' not in r for r in allrows) and 'PRIVATE_TEST' not in surf+book
        logging={'surface_scoped':len(rows)==2 and all(r['request']['uri']=='.html' for r in rows),'book_category_only':len(books)==2 and all(r['request']['uri'] in ('','.html','.pdf','.epub','/') for r in books),'filtered':privacy}
    report={'schema':'operium.caddy-http-qualification/v1','version':version,'live_config_adaptation':config,'fixtures':results,'audience_logging':logging}
    print(json.dumps(report,indent=2))
    return 0 if config['adapted'] and all(logging.values()) and all(x['original_regressions_pass'] for x in results.values()) else 1

if __name__=='__main__':raise SystemExit(main())
