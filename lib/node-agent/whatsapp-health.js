/** Independent, read-only observation of the local WhatsApp daemon's current invocation. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const UNIT = 'agent-john-whatsapp.service';
const CONNECTION = '^\\[connection\\] (connecting|open|close|pairing_required)$|"event":"whatsapp_(pairing_required|connection_closed)"';
const HEALTH = '"event":"whatsapp_health_probe"';
const safeReason = new Set(['server_ack','invalid_ack','ping_failed','not_connected','connection_changed']);
const safeCode = value => Number.isInteger(value) && value >= 100 && value <= 999 ? value : null;
function record(raw) {
  if (!raw.trim()) return null;
  const entry = JSON.parse(raw.trim());
  const ms = Number(entry.__REALTIME_TIMESTAMP) / 1000;
  if (!Number.isFinite(ms) || ms <= 0 || typeof entry.MESSAGE !== 'string') throw new Error('invalid journal record');
  let body = null;
  if (entry.MESSAGE.startsWith('{')) body = JSON.parse(entry.MESSAGE);
  return { ms, message: entry.MESSAGE, body };
}
export function classifyWhatsappHealth(transition, probe, now = Date.now(), maxAgeMs = 95_000) {
  const observed = transition ? new Date(transition.ms).toISOString() : null;
  const base = { connection_observed_at: observed, last_probe_at: probe ? new Date(probe.ms).toISOString() : null };
  if (!transition) return { ...base, state:'unknown', error:'no_connection_evidence' };
  const e = transition.body;
  if (transition.message === '[connection] pairing_required' || e?.event === 'whatsapp_pairing_required') return { ...base, state:'pairing_required', error:'pairing_required', status_code:safeCode(e?.status_code) };
  if (transition.message !== '[connection] open') return { ...base, state:'disconnected', error:'not_open', status_code:safeCode(e?.status_code) };
  // Only accept the supported reporting cadences; legacy daemons retain the 95s window.
  const reportMs = probe?.body?.next_report_ms;
  const freshnessMs = [90000,300000,900000].includes(reportMs) ? reportMs + 65000 : maxAgeMs;
  if (!probe || probe.ms < transition.ms || now - probe.ms > freshnessMs || probe.ms > now + 5000) return { ...base, state:'unverified', error:'no_fresh_server_ack' };
  if (probe.body?.ok !== true || probe.body?.reason !== 'server_ack') return { ...base, state:'degraded', error:safeReason.has(probe.body?.reason) ? probe.body.reason : 'probe_failed', status_code:safeCode(probe.body?.status_code) };
  return { ...base, state:'connected', error:null, evidence:'authenticated_server_ack', next_report_ms:[90000,300000,900000].includes(reportMs)?reportMs:null, round_trip_ms:Number.isFinite(probe.body.latency_ms) && probe.body.latency_ms >= 0 ? probe.body.latency_ms : null };
}
export async function observeWhatsappHealth({ run=exec, now=Date.now, platform=process.platform, expected=false, timeoutMs=5000 }={}) {
  if (platform !== 'linux') return { skipped:true, skip_reason:'not_systemd_linux' };
  async function show() {
    const args = ['show',UNIT,'-p','LoadState','-p','ActiveState','-p','InvocationID','-p','MainPID'];
    let stdout;
    try { ({stdout}=await run('systemctl',args,{timeout:timeoutMs,maxBuffer:16384})); }
    catch (e) { if (typeof e.stdout !== 'string' || !e.stdout.includes('LoadState=not-found')) throw e; stdout=e.stdout; }
    return Object.fromEntries(stdout.trim().split('\n').map(l=>l.split(/=(.*)/s).slice(0,2)));
  }
  async function latest(id, pattern) {
    try {
      const {stdout}=await run('journalctl',['--quiet','--no-pager','-o','json','-n','1',`--grep=${pattern}`,`_SYSTEMD_INVOCATION_ID=${id}`],{timeout:timeoutMs,maxBuffer:65536});
      return record(stdout);
    } catch (e) {
      if (e.code === 1 && e.stdout === '' && e.stderr === '') return null;
      throw e;
    }
  }
  try {
    const before = await show();
    if (before.LoadState === 'not-found' && !expected) return {skipped:true,skip_reason:'no_local_whatsapp_service'};
    if (before.LoadState !== 'loaded' || before.ActiveState !== 'active') return {state:'stopped',error:'service_not_active'};
    if (!/^[a-f0-9]{32}$/.test(before.InvocationID || '') || !(Number(before.MainPID)>0)) return {state:'unknown',error:'no_current_invocation'};
    const [transition,probe]=await Promise.all([latest(before.InvocationID,CONNECTION),latest(before.InvocationID,HEALTH)]);
    const after=await show();
    if (after.InvocationID !== before.InvocationID || after.ActiveState !== 'active' || after.MainPID !== before.MainPID) return {state:'unknown',error:'service_changed_during_probe'};
    return classifyWhatsappHealth(transition,probe,now());
  } catch { return {state:'unknown',error:'observation_unavailable'}; }
}
