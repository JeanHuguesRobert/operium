import test from "node:test";
import assert from "node:assert/strict";
import {openNodeMemoryDb} from "../lib/node-agent/db.js";
import {listCopEvents} from "../lib/node-agent/cop-events.js";
import {observeGuideEvidence,readGuideJournalPage} from "../lib/node-agent/guide-evidence-reader.js";
import {projectStoredCapabilityEpisodes} from "../lib/node-agent/capability-episode-memory.js";
const node="resource://fracta2",now=()=> "2026-12-29T12:00:00Z";
const row=(cursor,id,phase="completed")=>({cursor,observation:{schema:"cogentia.guide-service-observation/v1",phase,id}});
const qualify=(e,node)=>({schema:"operium.capability-evidence/v1",id:e.id,at:"2026-12-29T10:00:00Z",scope:{node,service:"guide",profile:"fractavolta",capability:"synthesis",policy:"legacy-guide"},result:"negative",expectation:"nominal",origin:"unqualified",evidence_ref:"guide-observation:"+e.id,reason:"provider_unavailable"});
test("preview does not advance, record persists and next poll resumes after committed page",async()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const readPage=async cursor=>({rows:cursor===null?[row("s=1","f1","started"),row("s=2","f1")]:cursor==="s=2"?[row("s=3","f2")]:[],more:false});
  const options={node,now,readPage,qualify};
  assert.equal((await observeGuideEvidence(db,options)).new_facts,1);
  assert.equal(listCopEvents(db).length,0);
  assert.equal((await observeGuideEvidence(db,{...options,mode:"record"})).cursor_advanced,true);
  const second=await observeGuideEvidence(db,{...options,mode:"record"});
  assert.equal(second.new_facts,1);assert.equal(second.open_count,1);
  assert.equal((await observeGuideEvidence(db,{...options,mode:"record"})).new_facts,0);
  assert.equal(projectStoredCapabilityEpisodes(db,{now:now()}).scopes[0].episodes[0].occurrences,2);
  assert.equal(listCopEvents(db,{kind:"fbf.guide.evidence.cursor.v1"}).length,2);
 }finally{db.close();}
});
test("cursor seek must match exactly; lookahead is not consumed",async()=>{
 const encode=rows=>rows.map(r=>JSON.stringify({__CURSOR:r.cursor,MESSAGE:"GUIDE_OBSERVATION "+JSON.stringify(r.observation)})).join("\n");
 const all=Array.from({length:258},(_,i)=>row("s="+i,"f"+i));
 const read=await readGuideJournalPage("s=0",{run:async(cmd,args)=>{assert.ok(args.includes("--cursor=s=0"));return {stdout:encode(all)};}});
 assert.equal(read.rows.length,256);assert.equal(read.rows[0].cursor,"s=1");assert.equal(read.rows.at(-1).cursor,"s=256");assert.equal(read.more,true);
 await assert.rejects(readGuideJournalPage("s=0",{run:async()=>({stdout:encode(all.slice(1))})}),/guide_evidence_cursor_gap/);
});
test("failed checkpoint leaves facts durable; replay adds no duplicate and advances",async()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const options={node,now,qualify,mode:"record",readPage:async()=>({rows:[row("s=1","f1")],more:false})};
  db.exec("CREATE TRIGGER fail_cursor BEFORE INSERT ON cop_events WHEN NEW.kind='fbf.guide.evidence.cursor.v1' BEGIN SELECT RAISE(ABORT,'checkpoint_failed'); END;");
  await assert.rejects(observeGuideEvidence(db,options),/checkpoint_failed/);
  assert.equal(listCopEvents(db,{kind:"fbf.capability.evidence.v1"}).length,1);
  db.exec("DROP TRIGGER fail_cursor");
  const replay=await observeGuideEvidence(db,options);
  assert.equal(replay.new_facts,0);assert.equal(replay.cursor_advanced,true);
 }finally{db.close();}
});
test("unreadable event or missing cursor does not advance",async()=>{
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const options={node,now,qualify,mode:"record"};
  await assert.rejects(observeGuideEvidence(db,{...options,readPage:async()=>({rows:[row("s=1","f1"),row("s=2","f2","invalid")]})}),/guide_evidence_phase_invalid/);
  await assert.rejects(observeGuideEvidence(db,{...options,readPage:async()=>{throw Error("guide_evidence_cursor_gap");}}),/guide_evidence_cursor_gap/);
  assert.equal(listCopEvents(db).length,0);
 }finally{db.close();}
});

test("resident worker calls the local reader in preview and records only when configured",async()=>{
 const {createProbeWorker}=await import("../lib/node-agent/probe-worker.js");
 const {loadOnaConfig}=await import("../lib/node-agent/config.js");
 const {db}=openNodeMemoryDb({dbPath:":memory:"});
 try{
  const config=loadOnaConfig({ONA_COP_DELIVERY:"0",ONA_GUIDE_HEALTH_URL:"http://127.0.0.1:8791/guide/health"});
  const calls=[];
  const worker=()=>createProbeWorker({db,config,
   probeServices:async()=>({probed_at:now(),probes:[]}),
   observeGuideEvidence:async(db,args)=>{
    calls.push(args.mode);
    return observeGuideEvidence(db,{...args,now,qualify,readPage:async cursor=>({rows:cursor?[]:[row("s=1","f1")],more:false})});
   }});
  const run=()=>worker().runCycle({peerSync:false,copDelivery:false,log:false});
  assert.equal((await run()).guide_evidence.new_facts,1);
  assert.deepEqual(calls,["preview"]);assert.equal(listCopEvents(db,{kind:"fbf.capability.evidence.v1"}).length,0);
  config.env.ONA_GUIDE_EVIDENCE_MODE="record";
  assert.equal((await run()).guide_evidence.cursor_advanced,true);
  assert.equal((await run()).guide_evidence.new_facts,0);
  assert.deepEqual(calls,["preview","record","record"]);
  config.env.ONA_GUIDE_HEALTH_URL="https://remote.example/guide/health";
  assert.equal((await run()).guide_evidence,null);
  assert.equal(calls.length,3);
 }finally{db.close();}
});
