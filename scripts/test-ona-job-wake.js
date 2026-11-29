import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeMemoryDb } from "../lib/node-agent/db.js";
import { createJobScheduler, listScheduledJobs, syncScheduledJobs, wakeScheduledJob } from "../lib/node-agent/job-scheduler.js";

test("durable job wake is deduplicated and survives completion of a running job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ona-wake-"));
  const dbPath = join(dir, "test.sqlite");
  const script = join(dir, "fixture.mjs");
  writeFileSync(script, "export async function runScheduledHeartbeat({fetch}) {return fetch();}");
  const {db} = openNodeMemoryDb({dbPath});
  const {db:peer} = openNodeMemoryDb({dbPath});
  try {
    const job = {job_id:"test-consumer",kind:"script",interval_ms:60000,enabled:true,config:{script}};
    syncScheduledJobs(db,[job,{...job,job_id:"disabled",enabled:false}]);
    assert.equal(wakeScheduledJob(db,{jobId:"missing",observationRef:"test:1"}).error,"job_not_enabled");
    assert.equal(wakeScheduledJob(db,{jobId:"disabled",observationRef:"test:1"}).error,"job_not_enabled");
    const wake = ref => wakeScheduledJob(peer,{jobId:job.job_id,observationRef:ref});
    assert.equal(wake("test:1").duplicate,false);
    assert.equal(wake("test:1").duplicate,true);
    const scheduler = createJobScheduler({db,config:{env:{}}});
    let enter, release;
    const entered = new Promise(resolve=>enter=resolve);
    const held = new Promise(resolve=>release=resolve);
    const first = scheduler.runDueJobs({fetch:async()=>{enter();await held;return {ok:true};}});
    await entered;
    assert.equal((await scheduler.runDueJobs({force:true})).skipped,"job_in_progress");
    assert.equal(wake("test:2").duplicate,false);
    assert.equal(wake("test:2").duplicate,true);
    release();
    assert.equal((await first).ran,1);
    const row = ()=>listScheduledJobs(db).find(x=>x.job_id===job.job_id);
    assert.ok(Date.parse(row().next_run_at)<=Date.now());
    assert.equal((await scheduler.runDueJobs({fetch:async()=>({ok:true})})).ran,1);
    const next=row().next_run_at;
    assert.ok(Date.parse(next)>Date.now());
    assert.equal(wake("test:1").duplicate,true);
    assert.equal(row().next_run_at,next);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cop_events WHERE kind='ona.job.wake.v1'").get().n,2);
    assert.equal(row().run_count,2);
  } finally {peer.close();db.close();rmSync(dir,{recursive:true,force:true});}
});
