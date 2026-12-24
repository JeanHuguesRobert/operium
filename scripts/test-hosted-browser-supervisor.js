#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const script=fileURLToPath(new URL("../templates/hosted-browser/supervise-hosted-browser.sh",import.meta.url));
const root=fs.mkdtempSync(path.join(os.tmpdir(),"operium-browser-supervisor-test-"));
try {
 const browser=path.join(root,"fake-browser.sh");
 fs.writeFileSync(browser,"#!/bin/sh\nexit "+(process.platform==="win32"?"7":"7")+"\n",{mode:0o700});
 const home=path.join(root,"home");
 fs.mkdirSync(home);
 const profile=path.join(home,"profile");
 const log=path.join(home,"browser.log");
 const env={
  ...process.env,HOME:home,
  HOSTED_BROWSER_BINARY:browser,
  HOSTED_BROWSER_PROFILE_DIR:profile,
  HOSTED_BROWSER_SUPERVISOR_LOG:log,
  HOSTED_BROWSER_SUPERVISOR_PID:path.join(home,"pid"),
  HOSTED_BROWSER_CLEAR_LOCKS:"never",
  HOSTED_BROWSER_START_URL:"https://example.invalid/",
  HOSTED_BROWSER_CDP_PORT:"9231",
  HOSTED_CHROME_RESTART:"on-exit",
  HOSTED_CHROME_COOLDOWN_SECONDS:"1",
  HOSTED_BROWSER_HEALTHY_SECONDS:"45",
  HOSTED_BROWSER_MAX_CRASH_STREAK:"2",
  HOSTED_SUPERVISE_MAX_RUNS:"2",
 };
 const fail=spawnSync("bash",[script],{env,encoding:"utf8",timeout:9000});
 assert.equal(fail.status,0,fail.stderr);
 const events=fs.readFileSync(log,"utf8");
 assert.match(events,/event=supervisor_start/);
 assert.match(events,/event=start run=1/);
 assert.match(events,/event=exit run=1 code=7/);
 assert.match(events,/event=exit run=2 code=7/);
 assert.match(events,/event=stop reason=crash_streak/);
 assert.doesNotMatch(events,/https:\/\/example\.invalid\/|PASSWORD/);
 assert.equal(fs.existsSync(path.join(home,"pid")),false,"pid file must be removed");

 const once=spawnSync("bash",[script],{env:{
  ...env,
  HOSTED_BROWSER_SUPERVISOR_LOG:path.join(home,"once.log"),
  HOSTED_CHROME_RESTART:"off",
  HOSTED_BROWSER_MAX_CRASH_STREAK:"3"
 },encoding:"utf8",timeout:9000});
 assert.equal(once.status,7,"restart-off retains failing exit code");
 const onceLog=fs.readFileSync(path.join(home,"once.log"),"utf8");
 assert.equal((onceLog.match(/event=start run=/g)||[]).length,1);
 assert.match(onceLog,/event=stop reason=restart_off code=7/);
 console.log("hosted-browser bounded supervisor regression: PASS");
} finally {
 fs.rmSync(root,{recursive:true,force:true});
}

// Exercise voluntary sleep and wake without a real browser, network or profile.
const {spawn}=await import("node:child_process");
const {setTimeout: delay}=await import("node:timers/promises");
const idleRoot=fs.mkdtempSync(path.join(os.tmpdir(),"operium-browser-idle-test-"));
let child;
try {
 const home=path.join(idleRoot,"home");
 const bin=path.join(idleRoot,"bin");
 fs.mkdirSync(path.join(home,".hosted-browser"),{recursive:true});
 fs.mkdirSync(bin);
 const log=path.join(idleRoot,"supervisor.log");
 const state=path.join(idleRoot,"activity");
 const launches=path.join(idleRoot,"launches");
 fs.writeFileSync(state,"idle");
 fs.writeFileSync(path.join(bin,"ss"),`#!/bin/sh
case "$(cat "$IDLE_FIXTURE/activity")" in
 active) echo connection ;;
 idle) exit 0 ;;
 *) exit 2 ;;
esac
`,{mode:0o700});
 const browser=path.join(bin,"fake-brave");
 fs.writeFileSync(browser,`#!/bin/sh
printf '%s\\n' "$*" >> "$IDLE_FIXTURE/launches"
if test -f "$IDLE_FIXTURE/closed"; then
 while ! test -f "$IDLE_FIXTURE/finished"; do sleep 0.1; done
else
 while ! test -f "$IDLE_FIXTURE/closed"; do sleep 0.1; done
fi
exit 0
`,{mode:0o700});
 fs.writeFileSync(path.join(home,".hosted-browser","graceful-close-hosted-browser.js"),
  'if(process.argv[2]!=="--mark-clean") require("node:fs").writeFileSync(process.env.IDLE_FIXTURE+"/closed","yes");\n');
 const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,HOME:home,
  IDLE_FIXTURE:idleRoot,HOSTED_BROWSER_BINARY:browser,
  HOSTED_BROWSER_PROFILE_DIR:path.join(home,"profile"),
  HOSTED_BROWSER_SUPERVISOR_LOG:log,HOSTED_BROWSER_SUPERVISOR_PID:path.join(home,"supervisor.pid"),
  HOSTED_BROWSER_CLEAR_LOCKS:"never",HOSTED_BROWSER_START_URL:"https://example.invalid/",
  HOSTED_BROWSER_CDP_PORT:"9231",HOSTED_BROWSER_VNC_PORT:"8452",HOSTED_BROWSER_RFB_PORT:"5910",
  HOSTED_BROWSER_LOAD_EXTENSION:"",HOSTED_CHROME_RESTART:"on-exit",
  HOSTED_CHROME_COOLDOWN_SECONDS:"1",HOSTED_SUPERVISE_MAX_RUNS:"2",
  HOSTED_BROWSER_IDLE_MODE:"human-only",HOSTED_BROWSER_IDLE_SECONDS:"2",HOSTED_BROWSER_IDLE_POLL_SECONDS:"1"};
 const read=p=>fs.existsSync(p)?fs.readFileSync(p,"utf8"):"";
 const until=async(predicate,label)=>{
  for(let i=0;i<100;i++){if(predicate())return;await delay(100);}
  assert.fail(label+"; log="+read(log));
 };
 child=spawn("bash",[script],{env,stdio:"ignore"});
 let exited=new Promise((resolve,reject)=>{child.once("exit",resolve);child.once("error",reject);});
 await until(()=>read(log).includes("event=cold_start_wait"),"cold start waits for demand without marker");
 await delay(2400);
 assert.equal(read(launches),"","disconnected cold start must not launch browser");
 assert.equal(fs.existsSync(path.join(home,"profile",".operium-dormant")),false,"cold start must not fabricate a clean-exit marker");
 fs.writeFileSync(state,"active");
 await until(()=>read(launches).includes("example.invalid"),"first connection launches new profile");
 await delay(2600);
 assert.equal(fs.existsSync(path.join(idleRoot,"closed")),false,"connected user must not be closed");
 fs.writeFileSync(state,"unknown");
 await delay(2600);
 assert.equal(fs.existsSync(path.join(idleRoot,"closed")),false,"unknown activity must not cause closure");
 fs.writeFileSync(state,"idle");
 const marker=path.join(home,"profile",".operium-dormant");
 await until(()=>read(marker).trim()==="operium-dormant-v1","graceful dormant transition");
 assert.equal(read(launches).trim().split("\n").length,1,"dormant must not restart");
 assert.equal(read(marker).trim(),"operium-dormant-v1");
 assert.equal(fs.statSync(marker).mode&0o777,0o600);
 child.kill("SIGTERM");
 await exited;
 child=spawn("bash",[script],{env,stdio:"ignore"});
 exited=new Promise((resolve,reject)=>{child.once("exit",resolve);child.once("error",reject);});
 await until(()=>read(log).includes("event=dormant_restored"),"dormancy survives supervisor restart");
 await delay(1300);
 assert.equal(read(launches).trim().split("\n").length,1,"restart must not wake dormant profile");
 fs.writeFileSync(state,"active");
 await until(()=>read(launches).includes("--restore-last-session"),"wake restores session");
 assert.equal(fs.existsSync(marker),false,"wake clears durable dormancy");
 assert.match(read(log),/event=wake reason=connection/);
 fs.writeFileSync(path.join(idleRoot,"finished"),"yes");
 assert.equal(await exited,0);
 console.log("hosted-browser human-only graceful idle/wake regression: PASS");
} finally {
 if(child&&child.exitCode===null){
  // Let the fixture browser exit before removing the sentinel directory.
  fs.writeFileSync(path.join(idleRoot,"closed"),"yes");
  fs.writeFileSync(path.join(idleRoot,"finished"),"yes");
  child.kill();
  await delay(350);
 }
 fs.rmSync(idleRoot,{recursive:true,force:true});
}
