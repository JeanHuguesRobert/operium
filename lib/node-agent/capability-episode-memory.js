// Durable evidence and explicit reconciliation in the existing ONA COP journal.
// This module accepts facts already qualified by a trusted local adapter.
// No HTTP admission, automatic repair, new store or execution authority.
import {createHash} from "node:crypto";
import {appendCopEvent,getCopEvent} from "./cop-events.js";
import {normalizeCapabilityEvidence,projectCapabilityEpisodes} from "./capability-episodes.js";

export const CAPABILITY_EVIDENCE_KIND="fbf.capability.evidence.v1";
export const CAPABILITY_RECONCILIATION_KIND="fbf.capability.reconciliation.v1";
const MAX_FACTS=20000,MAX_BATCH=256;
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const factId=id=>"fbf:capability:fact:"+digest(id);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const byId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;

function readFacts(db){
  const rows=db.prepare("SELECT id,envelope_json FROM cop_events WHERE kind=? ORDER BY seq LIMIT ?").all(CAPABILITY_EVIDENCE_KIND,MAX_FACTS+1);
  if(rows.length>MAX_FACTS)throw Error("capability_retained_evidence_limit");
  return rows.map(row=>{
    const f=normalizeCapabilityEvidence(JSON.parse(row.envelope_json).payload);
    if(row.id!==factId(f.id))throw Error("capability_stored_identity_mismatch");
    return f;
  });
}
function episodeList(p){
  return p.scopes.flatMap(g=>g.episodes.map(e=>({...e,scope_key:g.scope_key}))).sort(byId);
}
function summary(e){
  return {id:e.id,scope_key:e.scope_key,state:e.state,previous_episode_id:e.previous_episode_id,
    first_failure:e.first_failure.id,last_failure:e.last_failure.id,occurrences:e.occurrences,
    recovery:e.recovery?.id??null,cause_resolution:e.cause_resolution};
}
// Match by shared immutable failure facts, not an unstable chronological anchor.
// A split or merge is a relation, not an unconditional redirect.
function reconcile(before,after){
  const old=episodeList(before),next=episodeList(after);
  const oldById=new Map(old.map(e=>[e.id,e])),nextById=new Map(next.map(e=>[e.id,e]));
  const owner=new Map();
  for(const e of next)for(const f of e.failures)owner.set(f.id,e.id);
  const predecessors=new Map(),relations=[];
  for(const e of old){
    const hits=new Map();
    for(const f of e.failures){
      const id=owner.get(f.id);
      if(!id)throw Error("capability_failure_disappeared");
      hits.set(id,(hits.get(id)||0)+1);
    }
    const successors=[...hits].map(([id,shared_failures])=>({id,shared_failures})).sort(byId);
    for(const target of successors){
      if(!predecessors.has(target.id))predecessors.set(target.id,[]);
      predecessors.get(target.id).push(e.id);
    }
    if(successors.length!==1||successors[0].id!==e.id)
      relations.push({previous_id:e.id,successors});
  }
  const merges=[...predecessors].filter(([,ids])=>ids.length>1)
    .map(([id,ids])=>({id,previous_ids:ids.sort()})).sort(byId);
  const changed=next.filter(e=>!oldById.has(e.id)||!same(summary(oldById.get(e.id)),summary(e)))
    .map(summary);
  const superseded=old.filter(e=>!nextById.has(e.id)).map(e=>e.id);
  return {relations,merges,changed,superseded};
}
function options({now,coverage="unknown"}={}){
  if(typeof now!=="string"||!Number.isFinite(Date.parse(now))||!["unknown","partial","complete"].includes(coverage))
    throw Error("invalid_capability_memory_options");
  return {now:new Date(now).toISOString(),coverage};
}
function plan(db,input,opt){
  if(!Array.isArray(input)||input.length>MAX_BATCH)throw Error("invalid_capability_evidence_batch");
  const existing=readFacts(db),byFact=new Map(existing.map(f=>[f.id,f])),added=[];
  for(const raw of input){
    const f=normalizeCapabilityEvidence(raw),old=byFact.get(f.id);
    if(old){
      if(!same(old,f))throw Error("conflicting_capability_evidence_identity");
    }else{
      byFact.set(f.id,f);added.push(f);
    }
  }
  if(byFact.size>MAX_FACTS)throw Error("capability_retained_evidence_limit");
  const before=projectCapabilityEpisodes(existing,opt);
  const after=projectCapabilityEpisodes([...byFact.values()],opt);
  return {added:added.sort(byId),projection:after,reconciliation:reconcile(before,after)};
}
export function previewCapabilityEvidence(db,input,opts){
  const opt=options(opts),p=plan(db,input,opt);
  return {persisted:false,new_facts:p.added.length,projection:p.projection,reconciliation:p.reconciliation};
}
export function projectStoredCapabilityEpisodes(db,opts){
  return projectCapabilityEpisodes(readFacts(db),options(opts));
}
export function recordCapabilityEvidence(db,input,opts){
  const opt=options(opts);
  db.exec("BEGIN IMMEDIATE");
  try{
    const p=plan(db,input,opt);
    for(const f of p.added){
      const id=factId(f.id);
      if(getCopEvent(db,id))throw Error("capability_event_identity_collision");
      appendCopEvent(db,{id,packet_type:CAPABILITY_EVIDENCE_KIND,created_at:opt.now,payload:f});
    }
    let reconciliation_ref=null;
    if(p.added.length){
      const payload={schema:"operium.capability-reconciliation/v1",added_fact_ids:p.added.map(f=>f.id),...p.reconciliation};
      reconciliation_ref="fbf:capability:reconcile:"+digest(payload.added_fact_ids);
      if(getCopEvent(db,reconciliation_ref))throw Error("capability_reconciliation_identity_collision");
      appendCopEvent(db,{id:reconciliation_ref,packet_type:CAPABILITY_RECONCILIATION_KIND,created_at:opt.now,payload});
    }
    db.exec("COMMIT");
    return {persisted:true,new_facts:p.added.length,reconciliation_ref,projection:p.projection,reconciliation:p.reconciliation};
  }catch(e){db.exec("ROLLBACK");throw e;}
}
// The durable relation history preserves references already issued to FBF work.
// A split may include the old ID itself and another successor: do not silently
// resolve it to one of them. Consumers must read the relation and reconcile.
export function readCapabilityEpisodeRelations(db,episodeId){
  if(typeof episodeId!=="string"||!/^capability-episode:[a-f0-9]{64}$/.test(episodeId))throw Error("invalid_capability_episode_id");
  const rows=db.prepare("SELECT id,envelope_json FROM cop_events WHERE kind=? ORDER BY seq LIMIT ?").all(CAPABILITY_RECONCILIATION_KIND,MAX_FACTS+1);
  if(rows.length>MAX_FACTS)throw Error("capability_reconciliation_limit");
  const history=[];
  for(const row of rows){
    const p=JSON.parse(row.envelope_json).payload;
    for(const relation of p.relations)if(relation.previous_id===episodeId)
      history.push({reconciliation_ref:row.id,...relation});
  }
  return history;
}
