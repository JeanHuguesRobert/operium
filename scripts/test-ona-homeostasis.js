import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fullPressure, observeHomeostasis, recordHomeostasisTransition } from "../lib/node-agent/homeostasis.js";

const G = 1024 ** 3;
const psi = (a,b,c=0) => `some avg10=0 avg60=0 avg300=0 total=0\nfull avg10=${a} avg60=${b} avg300=${c} total=0\n`;
function fixture(current, mem, io) {
  return observeHomeostasis({platform:"linux", read(p) {
    if (p === "/proc/meminfo") return "MemAvailable: 5242880 kB\n";
    if (p.endsWith("memory.current")) return String(current);
    if (p.endsWith("memory.high")) return String(8*G);
    if (p.endsWith("memory.swap.current")) return String(G);
    if (p.endsWith("memory.swap.max")) return String(G);
    if (p.endsWith("/memory") || p.endsWith("/memory.pressure")) return mem;
    if (p.endsWith("/io") || p.endsWith("/io.pressure")) return io;
    throw Error("missing");
  }});
}
test("observed incident and recovery distinguish high usage from contention", () => {
  const incident = fixture(8589770752,psi(42.96,34.57),psi(96.05,86.85));
  assert.equal(incident.state,"urgent");
  assert.equal(incident.hosted_browser.state,"critical");
  assert.equal(incident.policy,"observe_only");
  assert.equal(incident.available_bytes,5*G);
  assert.equal(fixture(Math.round(7.7*G),psi(0,0),psi(0,0)).state,"normal");
  const recovery = fixture(6543712256,psi(0,0),psi(0,0));
  assert.equal(recovery.hosted_browser.state,"normal");
  assert.equal(fixture(7*G,psi(0,0),psi(0,0)).hosted_browser.state,"watch");
});
test("unsupported, missing and malformed inputs remain unknown", () => {
  assert.equal(fullPressure("some avg10=0 avg60=0 avg300=0"),null);
  assert.equal(fullPressure(psi(101,0)),null);
  assert.equal(observeHomeostasis({platform:"win32"}).state,"unknown");
  const missing=observeHomeostasis({platform:"linux",read(){throw Error("missing")}});
  assert.equal(missing.state,"unknown"); assert.equal(missing.available_bytes,null); assert.equal(missing.hosted_browser,null);
});
test("only transitions enter the existing journal", () => {
  const db=new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE event_log(kind TEXT,detail_json TEXT,logged_at TEXT)");
    const append=(db,k,s)=>db.prepare("INSERT INTO event_log VALUES(?,?,?)").run(k,JSON.stringify(s),s.observed_at);
    const normal=fixture(6*G,psi(0,0),psi(0,0));
    const critical=fixture(8*G,psi(40,30),psi(90,80));
    assert.equal(recordHomeostasisTransition(db,normal,{append}),true);
    assert.equal(recordHomeostasisTransition(db,normal,{append}),false);
    assert.equal(recordHomeostasisTransition(db,critical,{append}),true);
    assert.equal(recordHomeostasisTransition(db,normal,{append}),true);
  } finally {db.close();}
});
