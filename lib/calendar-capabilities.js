import { isDeepStrictEqual } from 'node:util';
import { parseWakePacket } from './cop-wake.js';
import { getCopEvent, COP_CALENDAR_KINDS } from './node-agent/cop-events.js';
import { toIcs } from "./calendar.js";
import { buildNodeCalendar } from "./node-agent/calendar-view.js";
import { runDueCalendarObligations } from "./node-agent/calendar-runner.js";
import { getCalendarObligation, upsertDnsWatch, upsertWakePacket } from "./node-agent/calendar-store.js";
import { applyContinuationResolve } from "./node-agent/cop-resolve.js";

/**
 * Shared calendar capabilities. HTTP, COP, and the CLI all call these.
 * They do not choose a transport.
 */
export function listCalendar(deps = {}) {
  return buildNodeCalendar({
    config: deps.config,
    db: deps.db,
    nodeId: deps.nodeId || deps.config?.nodeId,
    hostname: deps.hostname || deps.config?.hostname,
    now: deps.now,
    service: deps.service,
    project: deps.project,
    status: deps.status,
    kind: deps.kind,
    node: deps.node,
  });
}

export function scheduleCalendar(deps, packet) {
  const stored = upsertWakePacket(deps.db, packet, {
    node_id: deps.nodeId || deps.config?.nodeId,
    hostname: deps.hostname || deps.config?.hostname,
    now: deps.now,
  });
  return {
    schema: "operium.calendar.schedule.v1",
    ok: true,
    authorized: false,
    packet_type: "cop/node.wake.v1",
    obligation: stored,
  };
}

/** Host-owned projection of already commissioned work. The canonical work
 * journal is authoritative; this local calendar stores a wake reference only.
 * Existing obligations (including closed ones) must never be rescheduled by
 * reconciliation. Persist a new projection atomically with its wake event.
 */
export function reconcileCommissionedCalendarWakes(deps, wakes) {
  const {db}=deps, node=deps.nodeId || deps.config?.nodeId;
  const result={ok:true,created:0,existing:0,conflicts:[]};
  for(const wake of wakes){
    const parsed=parseWakePacket(wake), p=parsed.envelope?.payload, w=p?.packet?.payload;
    if(!parsed.ok||w?.kind!=='cop.work.wake'||!/^pkt-mcp-[0-9a-f-]{36}$/.test(w.packet_ref||'')||
      w.id!=='work-wake:'+w.packet_ref||wake.id!=='cop:wake:'+w.id||w.target_node!==node||
      p.packet.envelope?.packet_kind!=='cop.work.wake'||p.cadence?.kind!=='once'||
      wake.payload?.authorized!==false){
      result.conflicts.push({id:wake?.id??null,error:'invalid_commissioned_wake_projection'});continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try{
      const existing=getCalendarObligation(db,w.id), event=getCopEvent(db,wake.id);
      if(existing||event){
        if(existing?.kind==='cop.work.wake'&&existing.target_node===node&&
          event?.kind===COP_CALENDAR_KINDS.WAKE&&event.obligation_id===w.id&&
          isDeepStrictEqual(event.envelope?.payload,p)&&isDeepStrictEqual(existing.config?.wake?.payload,p))
          result.existing++;
        else result.conflicts.push({id:w.id,error:'commissioned_wake_projection_conflict'});
      }else if(getCopEvent(db,w.id)){
        result.conflicts.push({id:w.id,error:'commissioned_wake_projection_conflict'});
      }else{
        scheduleCalendar(deps,wake);result.created++;
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  result.ok=result.conflicts.length===0;
  return result;
}

export function watchDnsCalendar(deps, spec = {}) {
  const stored = upsertDnsWatch(deps.db, spec, {
    node_id: deps.nodeId || deps.config?.nodeId || spec.target_node,
    hostname: deps.hostname || deps.config?.hostname,
    now: deps.now || spec.now,
  });
  return {
    schema: "operium.calendar.watch.v1",
    ok: true,
    created: true,
    authorized: false,
    obligation: stored,
  };
}

export function resolveCalendar(deps, packet) {
  return applyContinuationResolve(deps.db, packet, {
    nodeId: deps.nodeId || deps.config?.nodeId,
    hostname: deps.hostname || deps.config?.hostname,
    now: deps.now,
  });
}

export async function tickCalendar(deps, options = {}) {
  const result = await runDueCalendarObligations(deps.db, {
    now: deps.now || options.now,
    fetch: options.fetch,
    resolver: options.resolver,
    log: options.log,
  });
  return {
    ...result,
    projection: listCalendar(deps),
  };
}

export function icsCalendar(deps, options = {}) {
  return toIcs(listCalendar(deps), { name: options.name || "FractaCalendar" });
}
