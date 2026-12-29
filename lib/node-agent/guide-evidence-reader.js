// Local journal, same service user as Guide. No public admission endpoint.
// Page cursor is a systemd cursor, not a timestamp or a summary statistic.
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {appendCopEvent,getCopEvent} from "./cop-events.js";
import {previewCapabilityEvidence,recordCapabilityEvidence} from "./capability-episode-memory.js";
const exec=promisify(execFile);
const KIND="fbf.guide.evidence.cursor.v1";
const SOURCE="mcp-cogentia.service";
const PREFIX="GUIDE_OBSERVATION ";
const PAGE=256;
const cursorOk=x=>typeof x==="string"&&x.length<=512&&/^[a-zA-Z0-9=;_-]+$/.test(x);
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function checkpoint(db,node){
 const row=db.prepare("SELECT envelope_json FROM cop_events WHERE kind=? AND json_extract(envelope_json,'$.payload.node')=? ORDER BY seq DESC LIMIT 1").get(KIND,node);
 if(!row)return null;
 const p=JSON.parse(row.envelope_json).payload;
 if(p.source!==SOURCE||!cursorOk(p.cursor))throw Error("guide_evidence_checkpoint_invalid");
 return p.cursor;
}
export async function readGuideJournalPage(cursor,{run=exec}={}){
 if(cursor!==null&&!cursorOk(cursor))throw Error("guide_evidence_cursor_invalid");
 const args=["-u",SOURCE,"--grep","^GUIDE_OBSERVATION ","--output=json","--output-fields=MESSAGE","--no-pager","-n", "+"+(PAGE+1+(cursor?1:0))];
 if(cursor)args.push("--cursor="+cursor);
 let stdout;
 try{({stdout}=await run("journalctl",args,{timeout:3000,maxBuffer:2*1024*1024}));}
 catch(e){if(e.code===1&&!e.stdout&&!e.stderr)stdout="";else throw Error("guide_evidence_journal_unavailable");}
 const rows=String(stdout||"").split("\n").filter(Boolean).map(line=>{
  const r=JSON.parse(line);
  if(!cursorOk(r.__CURSOR)||typeof r.MESSAGE!=="string"||!r.MESSAGE.startsWith(PREFIX))throw Error("guide_evidence_journal_invalid");
  return {cursor:r.__CURSOR,observation:JSON.parse(r.MESSAGE.slice(PREFIX.length))};
 });
 if(cursor){
  // journalctl may seek to a nearby entry if the requested one vanished.
  // Never treat that as continuity or silently move the durable cursor.
  if(rows[0]?.cursor!==cursor)throw Error("guide_evidence_cursor_gap");
  rows.shift();
 }
 return {rows:rows.slice(0,PAGE),more:rows.length>PAGE};
}
function writeCheckpoint(db,node,previous,cursor,now){
 // A crash after evidence commit but before this checkpoint is harmless:
 // the next read replays exactly the same facts. CAS prevents regression.
 db.exec("BEGIN IMMEDIATE");
 try{
  if(checkpoint(db,node)!==previous)throw Error("guide_evidence_cursor_changed");
  const payload={schema:"operium.guide-evidence-cursor/v1",node,source:SOURCE,cursor,previous_cursor:previous};
  const id="fbf:guide:cursor:"+digest(payload);
  if(getCopEvent(db,id))throw Error("guide_evidence_cursor_identity_collision");
  appendCopEvent(db,{id,packet_type:KIND,created_at:now,payload});
  db.exec("COMMIT");
 }catch(e){db.exec("ROLLBACK");throw e;}
}
export async function observeGuideEvidence(db,{node,mode="preview",now=()=>new Date().toISOString(),readPage=readGuideJournalPage,qualify}={}){
 if(!["preview","record"].includes(mode)||typeof node!=="string"||!node)throw Error("invalid_guide_evidence_options");
 const prior=checkpoint(db,node);
 // The source is shared with the existing Guide projector; do not copy
 // its historical attribution or accept claimed provenance from HTTP.
 const qualifyFact=qualify??(await import("../../../cogentia/scripts/lib/guide-service-observation.mjs")).qualifyGuideCapabilityFact;
 const page=await readPage(prior);
 if(!Array.isArray(page?.rows)||page.rows.length>PAGE)throw Error("guide_evidence_page_invalid");
 const facts=[];
 for(const row of page.rows){
  if(!cursorOk(row.cursor)||row.observation?.schema!=="cogentia.guide-service-observation/v1")throw Error("guide_evidence_row_invalid");
  if(row.observation.phase==="completed")facts.push(qualifyFact(row.observation,node));
  else if(row.observation.phase!=="started")throw Error("guide_evidence_phase_invalid");
 }
 const opts={now:now(),coverage:"partial"}; // retained journal, not all historical traffic
 const p=mode==="record"?recordCapabilityEvidence(db,facts,opts):previewCapabilityEvidence(db,facts,opts);
 const next=page.rows.at(-1)?.cursor??prior;
 if(mode==="record"&&next!==prior)writeCheckpoint(db,node,prior,next,opts.now);
 return {ok:true,mode,coverage:"partial",rows:page.rows.length,more:page.more===true,
  cursor_advanced:mode==="record"&&next!==prior,prior_cursor_present:prior!==null,
  new_facts:p.new_facts,open_count:p.projection.open_count,review_count:p.projection.review_count,
  observation_count:p.projection.observation_count,
  matched_expected_tests:p.projection.scopes.reduce((n,g)=>n+g.matched_expected_tests,0)};
}
