import test from "node:test";
import assert from "node:assert/strict";
import { projectCapabilityEpisodes } from "../lib/node-agent/capability-episodes.js";
const scope={node:"resource://fracta2",service:"guide",profile:"fractavolta",capability:"synthesis",policy:"cloudflare-resident/v1"};
const now="2026-12-29T12:00:00Z";
const fact=(id,minute,result="negative",extra={})=>({schema:"operium.capability-evidence/v1",id,scope,
 at:`2026-12-29T10:${String(minute).padStart(2,"0")}:00Z`,result,expectation:"nominal",origin:"ordinary",
 evidence_ref:"fixture:"+id,reason:result==="negative"?"provider_unavailable":null,...extra});
const project=(facts,coverage="complete")=>projectCapabilityEpisodes(facts,{now,coverage});
const group=rows=>project(rows).scopes[0];

test("five failures and repeated polling are one episode with five occurrences",()=>{
 const failures=Array.from({length:5},(_,i)=>fact("f"+i,i));
 const p=project([...failures,...failures]);
 assert.equal(p.open_count,1);assert.equal(p.observation_count,5);assert.equal(p.duplicate_id_count,5);
 assert.equal(p.scopes[0].episodes[0].occurrences,5);
 assert.equal(p.scopes[0].episodes[0].id,group(failures).episodes[0].id);
});
test("fresh positive recovery and later recurrence are linked, not a root-cause resolution",()=>{
 const g=group([fact("f1",1),fact("f2",2),fact("p3",3,"positive"),fact("f4",4)]);
 const [a,b]=g.episodes;
 assert.equal(a.state,"recovered");assert.equal(a.recovery.id,"p3");assert.equal(a.cause_resolution,"not_attested");
 assert.equal(b.state,"open");assert.equal(b.previous_episode_id,a.id);assert.notEqual(b.id,a.id);
});
test("old positive, cache, refusal, unknown, and silence do not close a failure",()=>{
 const rows=[fact("p0",0,"positive"),fact("f1",1),fact("cache",2,"cached"),fact("r3",3,"refused"),fact("u4",4,"unknown")];
 const p=project(rows,"partial");
 assert.equal(p.open_count,1);assert.equal(p.scopes[0].episodes[0].recovery,null);
 assert.equal(projectCapabilityEpisodes(rows,{now:"2027-01-03T00:00:00Z",coverage:"unknown"}).open_count,1);
});
test("profile, policy, capability and node changes cannot close a different episode",()=>{
 for(const [key,value] of [["profile","privai"],["policy","other/v2"],["capability","retrieval"],["node","resource://other"],["service","other"]]){
  const p=project([fact("f",1),fact("p",2,"positive",{scope:{...scope,[key]:value}})]);
  assert.equal(p.scopes.length,2);assert.equal(p.open_count,1);
 }
});
test("expected negative test conforms only for the expected reason; nominal test failure matters",()=>{
 const neg=fact("neg",1,"negative",{origin:"reality_test",expectation:"expected_degradation",expected_reason:"provider_unavailable"});
 const mismatch=fact("mismatch",2,"negative",{origin:"reality_test",expectation:"expected_degradation",expected_reason:"quota_exhausted"});
 const nominal=fact("nominal",3,"negative",{origin:"reality_test"});
 const g=group([neg,mismatch,nominal]);
 assert.equal(g.matched_expected_tests,1);assert.equal(g.review_facts.length,1);
 assert.equal(g.episodes[0].first_failure.id,"nominal");
 assert.equal(group([neg]).operational_state,"not_attested");
});
test("expected test, unqualified and not-expected outcomes do not manufacture incidents or recovery",()=>{
 const g=group([fact("unknown",1,"negative",{expectation:"unknown",origin:"unqualified"}),
  fact("inactive",2,"negative",{expectation:"not_expected"}),fact("p",3,"positive",{expectation:"unknown"})]);
 assert.equal(g.episodes.length,0);assert.equal(g.review_facts.length,1);assert.equal(g.latest_positive,null);
});
test("late arrivals reconstruct chronology independent of delivery order",()=>{
 const ordered=[fact("early",0),fact("f",2),fact("p",3,"positive"),fact("late",4)];
 assert.deepEqual(project(ordered),project([ordered[3],ordered[2],ordered[1],ordered[0]]));
 assert.equal(group(ordered).episodes[0].first_failure.id,"early");
});
test("equal-time conflicting evidence cannot fabricate ordered recovery",()=>{
 const g=group([fact("f",1),fact("f2",2),fact("p",2,"positive")]);
 assert.equal(g.episodes[0].state,"open");assert.equal(g.review_facts[0].classification,"simultaneous_conflicting_evidence");
 assert.equal(group([fact("f",1),fact("f2",2),fact("p",2,"positive"),fact("later",3,"positive")]).episodes[0].state,"recovered");
});
test("conflicting evidence identity and malformed expected tests fail explicitly",()=>{
 assert.throws(()=>project([fact("same",1),fact("same",2)]),/conflicting_capability_evidence_identity/);
 assert.throws(()=>project([fact("bad",1,"negative",{expectation:"expected_degradation",expected_reason:"provider_unavailable"})]),/invalid_negative_test_expectation/);
 assert.throws(()=>project([fact("bad",1,"negative",{scope:{...scope,policy:"unknown"}})]),/nominal_policy_unqualified/);
});
test("absence of evidence remains an empty observation, not a success or recovery",()=>{
 const p=project([],"unknown");assert.equal(p.open_count,0);assert.equal(p.scopes.length,0);assert.equal(p.coverage,"unknown");
});
