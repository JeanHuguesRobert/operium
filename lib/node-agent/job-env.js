import fs from "node:fs";
import path from "node:path";
import { expandHome } from "../paths.js";

// The gateway heartbeat and its local health probe refer to the same
// enrolled consumer configuration. Do not mix it with ONA/Blackboard env.
export function gatewayEnvFiles(gateway, env = process.env) {
  const files = [gateway?.blackboard_env, gateway?.secrets_file,
    env.AGENT_GATEWAY_ATTRACTOR_ENV_FILE, env.AGENT_GATEWAY_ENV_FILE];
  const seen = new Set();
  return files.filter(Boolean).map(file => expandHome(String(file))).filter(file => {
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

export function loadEnvFiles(files = [], baseEnv = process.env) {
  const env = { ...baseEnv };
  const loaded = new Set();
  for (const file of files) {
    if (!file) continue;
    const resolved = path.resolve(expandHome(String(file)));
    if (!fs.existsSync(resolved)) continue;
    loadEnvFileInto(resolved, env, { loaded, overrideBase: true });
  }
  return env;
}

export function loadEnvFileInto(filePath, env = process.env, options = {}) {
  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    if (options.loaded?.has(key)) continue;
    if (!options.overrideBase && env[key] != null) continue;
    env[key] = unquoteEnvValue(match[2]);
    options.loaded?.add(key);
  }
  return env;
}

export function findDuplicateEnvKeys(content) {
  const seen = new Set();
  const duplicates = new Set();
  for (const line of String(content || "").split(/\r?\n/)) {
    const match = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) continue;
    const key = match[1];
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return [...duplicates].sort();
}

function unquoteEnvValue(value) {
  const trimmed = String(value || "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
