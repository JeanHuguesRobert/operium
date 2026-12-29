import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openNodeMemoryDb} from "../lib/node-agent/db.js";
import {listCopEvents,appendCopEvent} from "../lib/node-agent/cop-events.js";
import {runTtlSweeper} from "../lib/node-agent/ttl-sweeper.js";
import {recordCapabilityEvidence,previewCapabilityEvidence,projectStoredCapabilityEpisodes,readCapabilityEpisodeRelations,CAPABILITY_EVIDENCE_KIND,CAPABILITY_RECONCILIATION_KIND} from "../lib/node-agent/capability-episode-memory.js";
const scope={node:"resource://fracta2",service:"guide",profile:"fractavolta",capability:"synthesis",policy:"cloudflare-resident/v1"};
const opt={now:"2026-12-29T12:00:00Z",coverage:"partial"};
const fact=(id,minute,result="negative",extra={})=>({schema:"operium.capability-evidence/v1",id,scope,at:`2026-12-29T10:${String(minute).padStart(2,"0")}:00Z`,result,expectation:"nominal",origin:"ordinary",evidence_ref:"fixture:"+id,reason:result==="negative"?"provider_unavailable":null,...extra});
const episodes=p=>p.scopes[0].episodes;
const counts=db=>[CAPABILITY_EVIDENCE_KIND,CAPABILITY_RECONCILIATION_KIND].map(kind=>listCopEvents(db,{kind}).length);
test("preview writes nothing; facts and episode survive restart, TTL, empty poll and exact replay",()=>{
 const dir=mkdtempSync(join(tmpdir(),"capability-memory-")),dbPath=join(dir,"node.sqlite");
 let {db}=openNodeMemoryDb({dbPath});
 try{
  const f=fact("f",1),preview=previewCapabilityEvidence(db,[f],opt);
  assert.equal(preview.persisted,false);assert.deepEqual(counts(db),[0,0]);
  const first=recordCapabilityEvidence(db,[f],opt);
  assert.deepEqual(first.projection,preview.projection);assert.deepEqual(counts(db),[1,1]);
  db.close();({db}=openNodeMemoryDb({dbPath}));
  runTtlSweeper(db,{now:new Date("2027-01-03T00:00:00Z")});
  const later={now:"2027-01-03T00:00:00Z",coverage:"unknown"};
  assert.equal(projectStoredCapabilityEpisodes(db,later).open_count,1);
  assert.equal(recordCapabilityEvidence(db,[],later).new_facts,0);
  assert.equal(recordCapabilityEvidence(db,[f,f],later).reconciliation_ref,null);
  assert.deepEqual(counts(db),[1,1]);
  assert.equal(episodes(projectStoredCapabilityEpisodes(db,later))[0].id,episodes(first.projection)[0].id);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test("late earlier failure preserves historical reference through an explicit reanchor",()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const a=recordCapabilityEvidence(db,[fact("f2",2)],opt),old=episodes(a.projection)[0].id;
  const b=recordCapabilityEvidence(db,[fact("f1",1)],opt),fresh=episodes(b.projection)[0].id;
  assert.notEqual(old,fresh);assert.equal(b.projection.open_count,1);
  assert.deepEqual(b.reconciliation.relations,[{previous_id:old,successors:[{id:fresh,shared_failures:1}]}]);
  assert.deepEqual(b.reconciliation.superseded,[old]);
  assert.equal(readCapabilityEpisodeRelations(db,old)[0].reconciliation_ref,b.reconciliation_ref);
 }finally{db.close();}
});
test("late positive splits episode; old reference is explicitly ambiguous",()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const a=recordCapabilityEvidence(db,[fact("f1",1),fact("f3",3)],opt),old=episodes(a.projection)[0].id;
  const b=recordCapabilityEvidence(db,[fact("p2",2,"positive")],opt),[first,second]=episodes(b.projection);
  assert.equal(first.id,old);assert.equal(first.state,"recovered");assert.equal(second.state,"open");
  assert.equal(second.previous_episode_id,old);
  assert.equal(b.reconciliation.relations[0].successors.length,2);
  assert.ok(b.reconciliation.relations[0].successors.some(x=>x.id===old));
 }finally{db.close();}
});
test("late simultaneous failure invalidates earlier recovery and merges episodes explicitly",()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const a=recordCapabilityEvidence(db,[fact("f1",1),fact("p2",2,"positive"),fact("f3",3)],opt),[first,second]=episodes(a.projection);
  const b=recordCapabilityEvidence(db,[fact("late",2)],opt);
  assert.equal(b.projection.open_count,1);assert.equal(episodes(b.projection).length,1);
  assert.equal(episodes(b.projection)[0].id,first.id);assert.equal(episodes(b.projection)[0].recovery,null);
  assert.deepEqual(b.reconciliation.merges,[{id:first.id,previous_ids:[first.id,second.id].sort()}]);
  assert.deepEqual(b.reconciliation.superseded,[second.id]);
 }finally{db.close();}
});
test("conflicting or malformed batch is atomic; future evidence is rejected",()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  recordCapabilityEvidence(db,[fact("f",1)],opt);
  assert.throws(()=>recordCapabilityEvidence(db,[fact("new",2),fact("f",3)],opt),/conflicting_capability_evidence_identity/);
  assert.throws(()=>recordCapabilityEvidence(db,[fact("new",2),fact("bad",3,"negative",{expectation:"expected_degradation"})],opt),/invalid_negative_test_expectation/);
  assert.throws(()=>recordCapabilityEvidence(db,[fact("future",1,"positive",{at:"2027-01-01T00:00:00Z"})],opt),/future_capability_evidence/);
  assert.deepEqual(counts(db),[1,1]);
  assert.equal(projectStoredCapabilityEpisodes(db,opt).observation_count,1);
 }finally{db.close();}
});
test("database failure during reconciliation rolls back evidence too; journal remains append only",()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  appendCopEvent(db,{id:"calendar-fixture",packet_type:"cop/node.wake.v1",payload:{}});
  db.exec(`CREATE TRIGGER reject_episode_reconciliation BEFORE INSERT ON cop_events WHEN NEW.kind='${CAPABILITY_RECONCILIATION_KIND}' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END;`);
  assert.throws(()=>recordCapabilityEvidence(db,[fact("f",1)],opt),/fixture_failure/);
  assert.deepEqual(counts(db),[0,0]);assert.equal(listCopEvents(db).length,1);
  db.exec("DROP TRIGGER reject_episode_reconciliation");
  assert.equal(recordCapabilityEvidence(db,[fact("f",1)],opt).new_facts,1);
  assert.deepEqual(counts(db),[1,1]);
 }finally{db.close();}
});
