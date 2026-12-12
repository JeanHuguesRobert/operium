import fs from "node:fs";
import { appendEventLog } from "./db.js";

const KIND = "ona.homeostasis_transition";
const BROWSER_SLICE = "/sys/fs/cgroup/system.slice/system-hosted\\x2dbrowser.slice";

// Linux pressure stall information: percent of wall time lost to contention.
// Unknown readings are not zero, and an instantaneous classification is not
// permission to act. No process arguments, URLs or content are collected.
export function fullPressure(raw) {
  const match = String(raw).match(/^full\s+avg10=(\d+(?:\.\d+)?)\s+avg60=(\d+(?:\.\d+)?)\s+avg300=(\d+(?:\.\d+)?)(?:\s|$)/m);
  if (!match) return null;
  const [avg10, avg60, avg300] = match.slice(1).map(Number);
  return [avg10, avg60, avg300].every(v => v >= 0 && v <= 100)
    ? { avg10, avg60, avg300 } : null;
}

function counter(raw) {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

export function classifyPressure({ memory, io, utilization }) {
  if (!memory || !io) return "unknown";
  const sustained = Math.max(memory.avg60, io.avg60);
  if (sustained >= 10 && utilization != null && utilization >= 95) return "critical";
  if (sustained >= 10) return "urgent";
  if (sustained >= 5 || (utilization != null && utilization >= 85)) return "watch";
  return "normal";
}

export function observeHomeostasis({ read = p => fs.readFileSync(p, "utf8"), platform = process.platform, now = new Date() } = {}) {
  const observed_at = now.toISOString();
  if (platform !== "linux") return { observed_at, state: "unknown", reason: "unsupported_platform" };
  const get = p => { try { return read(p); } catch { return ""; } };
  const info = get("/proc/meminfo");
  const availableKiB = counter(info.match(/^MemAvailable:\s+(\d+)\s+kB$/m)?.[1] || "");
  const available_bytes = availableKiB == null || !Number.isSafeInteger(availableKiB * 1024) ? null : availableKiB * 1024;
  const memory = fullPressure(get("/proc/pressure/memory"));
  const io = fullPressure(get("/proc/pressure/io"));
  const slice = BROWSER_SLICE;
  const current = counter(get(slice + "/memory.current"));
  const high = counter(get(slice + "/memory.high"));
  const swap = counter(get(slice + "/memory.swap.current"));
  const swapMax = counter(get(slice + "/memory.swap.max"));
  const browserMemory = fullPressure(get(slice + "/memory.pressure"));
  const browserIo = fullPressure(get(slice + "/io.pressure"));
  const utilization = current != null && high != null && high > 0 ? Math.round(1000 * current / high) / 10 : null;
  const browser = current == null ? null : {
    current_bytes: current, high_bytes: high, swap_bytes: swap, swap_max_bytes: swapMax,
    high_percent: utilization, memory_full: browserMemory, io_full: browserIo,
    state: classifyPressure({ memory: browserMemory, io: browserIo, utilization }),
  };
  return { observed_at, available_bytes, memory_full: memory, io_full: io,
    state: classifyPressure({ memory, io, utilization: null }), hosted_browser: browser,
    policy: "observe_only" };
}

// Store changes of state in the existing bounded event journal, not a second
// time series or scheduler. The live status always reads the current gauges.
export function recordHomeostasisTransition(db, sample, { append = appendEventLog } = {}) {
  const previous = db.prepare("SELECT detail_json FROM event_log WHERE kind = ? ORDER BY logged_at DESC, rowid DESC LIMIT 1").get(KIND);
  let old;
  try { old = JSON.parse(previous?.detail_json || "null"); } catch { old = null; }
  if (old?.state === sample.state && old?.hosted_browser?.state === sample.hosted_browser?.state) return false;
  append(db, KIND, sample);
  return true;
}
