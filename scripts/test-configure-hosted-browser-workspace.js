#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const script=fileURLToPath(new URL("./ops/configure-hosted-browser-workspace.sh",import.meta.url));
const root=fs.mkdtempSync(path.join(os.tmpdir(),"operium-workspace-config-"));
try {
 const file=path.join(root,"hosted-synthetic.env");
 const initial="HOSTED_BROWSER_DISPLAY=7\nHOSTED_BROWSER_START_URL=https://example.invalid/\nPRIVATE_SENTINEL=SHOULD_NOT_BE_EMITTED\n";
 fs.writeFileSync(file,initial,{mode:0o600});
 const run=(args)=>spawnSync("bash",[script,...args],{encoding:"utf8",timeout:3500,
  env:{...process.env,OPERIUM_HOSTED_BROWSER_ENV_DIR:root}});
 const plan=run(["--unix","hosted-synthetic","--session","kiosk","--assurance","lab-sesame","--bind","public","--dry-run","--restart"]);
 assert.equal(plan.status,0,plan.stderr);
 assert.match(plan.stdout,/session=kiosk/);
 assert.match(plan.stdout,/hosted-synthetic\.service/);
 assert.doesNotMatch(plan.stdout,/SHOULD_NOT_BE_EMITTED/);
 assert.equal(fs.readFileSync(file,"utf8"),initial);
 const forbidden=run(["--unix","hosted-synthetic","--session","desktop","--assurance","lab-sesame","--bind","public","--waiver","principal-lab","--dry-run"]);
 assert.equal(forbidden.status,75);
 assert.match(forbidden.stdout,/deny/);
 assert.equal(fs.readFileSync(file,"utf8"),initial);
 const invalid=run(["--unix","hosted-synthetic","--session","kiosk","--cooldown","999","--dry-run"]);
 assert.equal(invalid.status,64);
 assert.equal(fs.readFileSync(file,"utf8"),initial);
 const idle=run(["--unix","hosted-synthetic","--idle-mode","human-only","--dry-run"]);
 assert.equal(idle.status,0,idle.stderr);
 assert.match(idle.stdout,/idle_mode=human-only idle_seconds=1800/);
 const short=run(["--unix","hosted-synthetic","--idle-mode","human-only","--idle-seconds","60","--dry-run"]);
 assert.equal(short.status,0,short.stderr);
 assert.match(short.stdout,/idle_seconds=60/);
 const badIdle=run(["--unix","hosted-synthetic","--idle-mode","human-only","--idle-seconds","0","--dry-run"]);
 assert.equal(badIdle.status,64);
 const restartOff=run(["--unix","hosted-synthetic","--idle-mode","human-only","--chrome-restart","off","--dry-run"]);
 assert.equal(restartOff.status,75);
 fs.writeFileSync(file,initial+"HOSTED_BROWSER_IDLE_MODE=human-only\nHOSTED_BROWSER_IDLE_SECONDS=1200\n");
 const preserved=run(["--unix","hosted-synthetic","--dry-run"]);
 assert.equal(preserved.status,0,preserved.stderr);
 assert.match(preserved.stdout,/idle_mode=human-only idle_seconds=1200/);
 const disabled=run(["--unix","hosted-synthetic","--idle-mode","disabled","--dry-run"]);
 assert.equal(disabled.status,0,disabled.stderr);
 assert.match(disabled.stdout,/idle_mode=disabled idle_seconds=0/);
 fs.writeFileSync(file,initial+"HOSTED_BROWSER_LOAD_EXTENSION=/fixture/extension\n");
 const agent=run(["--unix","hosted-synthetic","--idle-mode","human-only","--dry-run"]);
 assert.equal(agent.status,75);
 fs.writeFileSync(file,initial);
 const badUnix=run(["--unix","../../somewhere","--dry-run"]);
 assert.equal(badUnix.status,64);
 console.log("hosted-workspace config dry-run and strict policy: PASS");
} finally {fs.rmSync(root,{recursive:true,force:true});}
