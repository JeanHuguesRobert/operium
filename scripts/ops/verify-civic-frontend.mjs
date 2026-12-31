// #93: read-only Chromium reality test for the common Platform candidate.
// Real origin identity and public registry, no account, token or write fixture.
// This smoke test is not a substitute for #59's feature-specific acceptance.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const release = process.argv[2];
if (!release) throw Error('Usage: verify-civic-frontend.mjs CANDIDATE_RELEASE | --live');
const live = release === '--live';
const manifest = live ? null : JSON.parse(await readFile(path.join(release, 'manifest.json'), 'utf8'));
const files = new Map();
const hash = data => createHash('sha256').update(data).digest('hex');
if (manifest) {
  for (const [file, digest] of Object.entries(manifest.files)) {
    if (!/^(?:index\.html|assets\/[A-Za-z0-9_.-]+|images\/(?:favicon\.svg|og-image\.png))$/.test(file)) throw Error('invalid_manifest_path');
    const bytes = await readFile(path.join(release, 'web', file));
    if (hash(bytes) !== digest) throw Error('candidate_digest_mismatch: '+file);
    files.set('/'+file, bytes);
  }
  if (!files.has('/index.html')) throw Error('candidate_index_missing');
}
const origins = [
  ['pertitellu.baronsmariani.org','00000000-0000-0000-0000-000000000010','U Pertitellu'],
  ['lepp.baronsmariani.org','56cc64dd-56a9-452d-8bac-d0fdd8b179e7','Le Petit Parti'],
];
const civicTables = new Set(['posts','groups','comments','reactions','subscriptions','wiki_pages','propositions','votes','delegations','tasks','missions','consultations']);
const mime = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const browser = await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium', args:['--no-sandbox','--disable-dev-shm-usage']});
const results=[];
try {
  for(const [host, id, label] of origins){
    const context=await browser.newContext({serviceWorkers:'block'});
    // Realtime is not part of this read-only test. Do not treat the resulting
    // connection indicator as a service failure or establish a write session.
    await context.routeWebSocket('**/*',ws=>ws.close());
    const page=await context.newPage();
    const errors=[],unsituated=[],blocked=[];
    page.on('pageerror',error=>errors.push(error.message.slice(0,200)));
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),method=req.method();
      if(!['GET','HEAD','OPTIONS'].includes(method)){
        blocked.push(method+' '+u.hostname+u.pathname);
        return route.fulfill({status:403,contentType:'application/json',body:'{"error":"read_only_probe"}'});
      }
      if(u.hostname===host){
        if(live||u.pathname.startsWith('/api/')||u.pathname==='/health')return route.continue();
        const staticFile=files.get(u.pathname);
        if(staticFile)return route.fulfill({contentType:mime[path.extname(u.pathname)]||'application/octet-stream',body:staticFile});
        if(u.pathname.startsWith('/assets/')||u.pathname.startsWith('/images/'))return route.fulfill({status:404,body:''});
        return route.fulfill({contentType:'text/html',body:files.get('/index.html')});
      }
      if(u.protocol==='https:'&&u.hostname.endsWith('.supabase.co')){
        const table=/^\/rest\/v1\/([^/]+)$/.exec(u.pathname)?.[1];
        if(civicTables.has(table)&&u.searchParams.get('instance_id')!=='eq.'+id){
          unsituated.push(u.pathname);
          return route.fulfill({status:403,contentType:'application/json',body:'{"error":"unsituated_read_probe"}'});
        }
        return route.continue();
      }
      return route.abort();
    });
    try {
      for(const route of ['/','/profile']){
        errors.length=unsituated.length=blocked.length=0;
        await page.goto('https://'+host+route,{waitUntil:'domcontentloaded',timeout:20000});
        await page.waitForFunction(()=>window.__OPHELIA_INSTANCE__||document.body.textContent.includes("Erreur d'initialisation"),{timeout:15000}).catch(()=>{});
        await page.waitForTimeout(1200);
        const observation=await page.evaluate(()=>({title:document.title,instance:window.__OPHELIA_INSTANCE__?.instanceId||null,body:document.body.innerText}));
        const defects=[],presentation=[];
        if(observation.instance!==id)defects.push('wrong_or_missing_instance');
        if(!observation.body.toLocaleLowerCase('fr').includes(label.toLocaleLowerCase('fr')))defects.push('missing_situated_name');
        if(route==='/'&&host.startsWith('lepp.')&&/(#PERTITELLU|\bCAPITALE\b|Consultations citoyennes Pertitellu)/i.test(observation.body))presentation.push('inherited_corte_branding');
        if(route==='/'&&!/en (?:cours de )?développement/i.test(observation.body))presentation.push('missing_progressive_availability');
        if(route==='/profile'&&!/profil citoyen/i.test(observation.body))defects.push('missing_civic_profile');
        if(route==='/profile'&&!/se connecter/i.test(observation.body))defects.push('missing_personal_signin');
        if(unsituated.length)defects.push('unsituated_legacy_reads');
        if(errors.length)defects.push('browser_errors');
        // A browser opening a public surface must not automatically create a
        // user or send writes. Some explicitly read-only RPCs may later be
        // qualified separately; do not silently execute unknown POSTs here.
        if(blocked.length)defects.push('unqualified_non_get_requests');
        results.push({host,route,ok:!defects.length,defects,presentation,instance:observation.instance,title:observation.title,
          unsituated:[...new Set(unsituated)],blocked:[...new Set(blocked)],errors:[...new Set(errors)]});
      }
    }finally{await context.close();}
  }
}finally{await browser.close();}
const ok=results.every(r=>r.ok);
console.log(JSON.stringify({ok,mode:live?'public':'candidate',revision:manifest?.revision||null,results}));
process.exitCode=ok?0:1;
