// Read-only, bounded presentation of the existing COP episode memory.
import {projectStoredCapabilityEpisodes} from "./capability-episode-memory.js";
export function projectCapabilityFbf(db,now=new Date().toISOString()){
 const last=db.prepare("SELECT logged_at,detail_json FROM event_log WHERE kind='ona.probe_cycle' ORDER BY id DESC LIMIT 1").get();
 const observation=last?JSON.parse(last.detail_json).guide_evidence:null;
 const coverage=observation?.ok===true&&observation.coverage==="partial"?"partial":"unknown";
 try{
  const p=projectStoredCapabilityEpisodes(db,{now,coverage});
  const episodes=p.scopes.flatMap(g=>g.episodes.map(e=>({id:e.id,scope:g.scope,state:e.state,
   previous_episode_id:e.previous_episode_id,opened_at:e.opened_at,last_failure_at:e.last_failure.at,
   last_reason:e.last_failure.reason,occurrences:e.occurrences,recovered_at:e.recovery?.at??null,
   cause_resolution:e.cause_resolution})));
  episodes.sort((a,b)=>Number(b.state==="open")-Number(a.state==="open")||b.last_failure_at.localeCompare(a.last_failure_at)||a.id.localeCompare(b.id));
  const scopes=p.scopes.map(g=>({scope:g.scope,operational_state:g.operational_state,
   latest_fact_at:g.latest_fact.at,latest_positive_at:g.latest_positive?.at??null,
   matched_expected_tests:g.matched_expected_tests,review_count:g.review_facts.length,
   open_count:g.episodes.filter(e=>e.state==="open").length}));
  return {schema:"operium.fbf-capability-view/v1",state:p.observation_count?"observed":"not_observed",
   coverage,observer_at:last?.logged_at??null,observer_ok:observation?.ok??null,
   observation_count:p.observation_count,open_count:p.open_count,review_count:p.review_count,
   recovered_count:episodes.filter(e=>e.state==="recovered").length,
   matched_expected_tests:scopes.reduce((n,g)=>n+g.matched_expected_tests,0),
   scope_count:scopes.length,episode_count:episodes.length,scopes:scopes.slice(0,50),episodes:episodes.slice(0,50)};
 }catch{
  return {schema:"operium.fbf-capability-view/v1",state:"projection_unavailable",coverage:"unknown",
   observer_at:last?.logged_at??null,observer_ok:observation?.ok??null};
 }
}
