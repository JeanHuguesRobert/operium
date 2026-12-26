import {readPublicSurfaceAudience} from './public-surface-audience-view.js';
// A read-only view over the canonical Corpus aggregate, not another collector.
const file='/var/lib/cogentia/state/public-corpus/discovery-counts.json';
const origin='https://corpus.fractavolta.com';
const day=t=>new Date(t).toISOString().slice(0,10);
const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=v=>Number(v).toLocaleString('fr-FR');
const labels={claimed_googlebot:'Googlebot',claimed_bingbot:'Bingbot',claimed_oai_searchbot:'OAI-SearchBot',claimed_chatgpt_user:'ChatGPT-User',claimed_gptbot:'GPTBot',claimed_other_crawler:'Autres robots déclarés',synthetic_probe:'Sondes de contrôle',unclassified:'Non classés'};
const groups=['methods','agents','representations','responses','routes','referrals'];
export async function readCorpusTraffic({hostname,now=Date.now(),readReport,readSurfaces=readPublicSurfaceAudience}={}){
 const base={schema:'operium.nasa.corpus-traffic.v1',origin,source:'cogentia.corpus-discovery/v1',source_node:'fracta2',observed_at:new Date(now).toISOString(),window_days:30};
 if(hostname!=='fracta2')return {...base,state:'remote_source',days:[],totals:null};
 const public_surfaces=readSurfaces({hostname,now});
 try{
  const read=readReport??(await import('../../../cogentia/scripts/lib/corpus-discovery-observer.js')).readDiscoveryReport;
  const report=await read(file,{now,strict:true});
  const stamp=Date.parse(report.updated_at);if(!Number.isFinite(stamp)||stamp>now)throw Error('invalid_source_time');
  const days=[],totals={requests:0,...Object.fromEntries(groups.map(k=>[k,{}]))},documents=new Map();let other=0,documentDays=0;
  for(let offset=29;offset>=0;offset--){
   const date=day(now-offset*86400000),d=report.days[date];
   if(!d){days.push({date,requests:null});continue;}
   days.push({date,requests:d.requests,document_observed:d.documents!==undefined});totals.requests+=d.requests;
   for(const g of groups)for(const [k,v] of Object.entries(d[g]))totals[g][k]=(totals[g][k]??0)+count(v);
   if(d.documents){documentDays++;other+=d.documents.other;for(const [k,v] of Object.entries(d.documents.counts))documents.set(k,(documents.get(k)??0)+v);}
  }
  if(!Number.isSafeInteger(totals.requests))throw Error('aggregate_overflow');
  const sorted=[...documents].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  return {...base,public_surfaces,state:now-stamp>300000?'stale':'observed',source_updated_at:report.updated_at,days,totals,document_summary:documentDays?{observed_days:documentDays,distinct_tracked:sorted.length,other_requests:other,returned_limit:50,top_tracked:sorted.slice(0,50).map(([path,requests])=>({path,requests}))}:null};
 }catch{return {...base,public_surfaces,state:'unavailable',days:[],totals:null};}
}
export function renderCorpusTraffic(report){
 const t=report.totals,d=report.document_summary;
 const max=Math.max(1,...report.days.map(x=>x.requests??0));
 const bars=report.days.map(x=>`<tr><td>${esc(x.date)}</td><td>${x.requests===null?'—':n(x.requests)}</td><td>${x.requests===null?'Non observé':`<span class="bar" style="width:${100*x.requests/max}%"></span>`}</td></tr>`).join('');
 const rows=o=>Object.entries(o??{}).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<tr><td>${esc(labels[k]??k)}</td><td>${n(v)}</td></tr>`).join('');
 const table=(title,o)=>`<section><h2>${title}</h2><table>${rows(o)}</table></section>`;
 const surfaces=report.public_surfaces?.items??[];
 const surfaceTable=surfaces.length?`<section><h2>Audience des surfaces publiques</h2><p>Observations indépendantes du Corpus ; ne pas additionner des fenêtres différentes. Les compteurs historiques incluent sondes et robots. HEAD est une reconnaissance ; 206 un transfert partiel ; 304 une revalidation. Les agents sont auto-déclarés ; les journaux antérieurs ne permettent pas de les classer.</p><table><thead><tr><th>Surface</th><th>Pages</th><th>PDF</th><th>EPUB</th><th>HEAD</th><th>206</th><th>304</th><th>Sondes</th><th>Ancien trafic non classable</th><th>État / période UTC</th></tr></thead><tbody>${surfaces.map(x=>`<tr><td><a href="${esc(x.canonical_url)}">${esc(x.id)}</a></td><td>${x.counts?n(x.counts.pages):'—'}</td><td>${x.kind==='book'&&x.counts?n(x.counts.pdf):'—'}</td><td>${x.kind==='book'&&x.counts?n(x.counts.epub):'—'}</td><td>${x.traffic?n(x.traffic.activities.head):'—'}</td><td>${x.traffic?n(x.traffic.activities.get_partial):'—'}</td><td>${x.traffic?n(x.traffic.activities.get_not_modified):'—'}</td><td>${x.traffic?n(x.traffic.agents.synthetic_probe):'—'}</td><td>${x.traffic?n(x.traffic.agents.historical_unknown):'—'}</td><td>${esc(x.state)}${x.observed_from?' · '+esc(x.observed_from)+' — '+esc(x.observed_until):''}</td></tr>`).join('')}</tbody></table>${surfaces.filter(x=>x.traffic).map(x=>`<details><summary>${esc(x.id)} — clients déclarés et activités</summary><p>${n(x.traffic.requests)} requêtes documentaires observées ; aucune identification de visiteurs uniques.</p><div class="grid">${table('Clients déclarés',x.traffic.agents)}${table('Activités',x.traffic.activities)}${table('Activités des sondes',x.traffic.synthetic_activities)}</div></details>`).join('')}</section>`:'';
 const docs=d?`<p>${d.observed_days} jour(s) avec observation documentaire · ${d.distinct_tracked} chemins suivis · ${n(d.other_requests)} requêtes hors capacité. Classement des chemins suivis, pas nécessairement exhaustif.</p><table><thead><tr><th>Document admis</th><th>Requêtes</th></tr></thead><tbody>${d.top_tracked.map(x=>`<tr><td><a href="${esc(origin+x.path)}">${esc(x.path)}</a></td><td>${n(x.requests)}</td></tr>`).join('')}</tbody></table>`:'<p>Pas encore de données par document. Les jours antérieurs ne sont pas reconstruits.</p>';
 return `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fréquentation du Corpus · La Nasa</title><style>body{font:16px/1.5 system-ui;background:#0b1118;color:#e8eef5;max-width:76rem;margin:1.5rem auto;padding:0 1rem}a{color:#73b7ff}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #26384a}td:last-child{font-variant-numeric:tabular-nums}td:first-child{overflow-wrap:anywhere}.bar{display:inline-block;background:#73b7ff;height:.75rem;min-width:0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:1rem}section{border:1px solid #26384a;border-radius:.5rem;padding:1rem}h1,h2{line-height:1.2}.muted{color:#a1b1c2}</style><h1>Fréquentation du Corpus</h1><p><a href="/">La Nasa</a> · <a href="/nasa/public-web">Public web</a> · <a href="/nasa/traffic.json">JSON</a> · <a href="${origin}/">Corpus public</a></p><p class="muted">Source : Fracta2 · UTC · ${esc(report.state)} · Dernière écriture : ${esc(report.source_updated_at??'inconnue')}</p>${report.state==='remote_source'?'<p>La source réside sur Fracta2. <a href="http://fracta2:8794/nasa/traffic">Voir la projection du nœud source.</a></p>':!t?'<p>Observation indisponible.</p>':`<h2>${n(t.requests)} requêtes observées</h2><p>Fenêtre glissante de 30 jours UTC, journée actuelle partielle. Requêtes et non visiteurs uniques. Les robots sont auto-déclarés. Les jours absents ne sont pas des zéros.</p><section><h2>Par jour</h2><table><thead><tr><th>UTC</th><th>Requêtes</th><th>Volume</th></tr></thead><tbody>${bars}</tbody></table></section><div class="grid">${table('Méthodes HTTP',t.methods)}${table('Clients déclarés',t.agents)}${table('Représentations',t.representations)}${table('Réponses HTTP',t.responses)}${table('Routes',t.routes)}${table('Provenances',t.referrals)}</div><h2>Documents consultés</h2>${docs}`}${surfaceTable}</html>`;
}
