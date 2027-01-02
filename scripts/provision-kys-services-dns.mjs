#!/usr/bin/env node
/**
 * Idempotent Cloudflare DNS-only CNAME provisioning for a FIXED allowlist.
 * No secret is printed. Default is read-only; --apply is explicit.
 * --site=id, or --site=services (default; backward-compatible), --site=museum, --site=orta, --site=cogentia, --site=corti, --site=2038, --site=pertitellu, --site=lepp, --site=corpus, --site=browser-jhn, --site=memoires or --site=oleole.
 * Run on the authorized operator workstation with CLOUDFLARE_API_TOKEN set,
 * or CLOUDFLARE_API_KEY (with CLOUDFLARE_EMAIL only for legacy global-key auth).
 * CLI availability and token access do not supply COP effect authorization.
 */
import process from 'node:process'

const SITES = Object.freeze({
  id: Object.freeze({ zone: 'acorsica.org', name: 'id.acorsica.org', target: 'fracta.fractavolta.com' }),
  services: Object.freeze({ zone: 'acorsica.org', name: 'services.acorsica.org', target: 'fracta.fractavolta.com' }),
  corpus: Object.freeze({ zone: 'fractavolta.com', name: 'corpus.fractavolta.com', target: 'fracta.fractavolta.com' }),
  'browser-jhn': Object.freeze({ zone: 'fractavolta.com', name: 'jeanhuguesrobert.browser.fractavolta.com', target: 'fracta.fractavolta.com' }),
  cogentia: Object.freeze({ zone: 'acorsica.org', name: 'cogentia.acorsica.org', target: 'fracta.fractavolta.com' }),
  corti: Object.freeze({ zone: 'acorsica.org', name: 'corti.acorsica.org', target: 'fracta.fractavolta.com' }),
  orta: Object.freeze({ zone: 'acorsica.org', name: 'orta.acorsica.org', target: 'fracta.fractavolta.com' }),
  pertitellu: Object.freeze({ zone: 'baronsmariani.org', name: 'pertitellu.baronsmariani.org', target: 'fracta.fractavolta.com' }),
  lepp: Object.freeze({ zone: 'baronsmariani.org', name: 'lepp.baronsmariani.org', target: 'fracta.fractavolta.com' }),
  '2038': Object.freeze({ zone: 'baronsmariani.org', name: '2038.baronsmariani.org', target: 'fracta.fractavolta.com' }),
  memoires: Object.freeze({ zone: 'baronsmariani.org', name: 'memoires.baronsmariani.org', target: 'fracta.fractavolta.com' }),
  oleole: Object.freeze({ zone: 'acorsica.org', name: 'oleole.acorsica.org', target: 'fracta.fractavolta.com' }),
  museum: Object.freeze({ zone: 'baronsmariani.org', name: 'museum.baronsmariani.org', target: 'fracta.fractavolta.com' }),
})
const argv = process.argv.slice(2)
const selectors = argv.filter(arg => arg.startsWith('--site='))
if (selectors.length > 1 || argv.some(arg => !['--apply','--migrate'].includes(arg) && !arg.startsWith('--site='))) {
  console.error('Usage: provision-kys-services-dns.mjs [--site=id|services|--site=museum|--site=orta|--site=cogentia|--site=corti|--site=2038|--site=pertitellu|--site=lepp|--site=corpus|--site=memoires|--site=oleole] [--apply]')
  process.exit(2)
}
const selected = selectors[0]?.slice('--site='.length) || 'services'
if (!Object.hasOwn(SITES, selected)) {
  console.error('BLOCKED: unknown DNS site; only fixed allowlist entries are permitted')
  process.exit(2)
}
const ZONE = SITES[selected].zone
const NAME = SITES[selected].name
const TARGET = SITES[selected].target
const API = 'https://api.cloudflare.com/client/v4'
const apply = argv.includes('--apply')
const migrate = argv.includes('--migrate')
if (migrate && selected !== 'oleole') {
  console.error('BLOCKED: --migrate is currently fixed to --site=oleole')
  process.exit(2)
}
const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN
const legacyKey = process.env.CLOUDFLARE_API_KEY
const legacyEmail = process.env.CLOUDFLARE_EMAIL

// The Agent JHN "Vault" is public.instance_config, NOT Supabase vault.secrets.
// Retrieval and the Cloudflare mutation happen in the same operator process;
// no decrypted secret is printed, written to disk, or passed to the assistant.
async function fromJhnVault() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return { available: false }
  if (new URL(url).hostname !== 'ndiysuhzmztatpxbkezn.supabase.co') {
    throw Error('Refusing vault access: SUPABASE_URL does not identify JHN project')
  }
  const response = await fetch(`${url}/rest/v1/instance_config?select=key,value&key=in.(cloudflare_api_token,cloudflare_api_key,cloudflare_email)`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw Error(`JHN instance_config metadata lookup failed: HTTP ${response.status}`)
  const rows = await response.json()
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]))
  const bearer = values.cloudflare_api_token
  if (bearer) return { available: true, headers: { Authorization: `Bearer ${bearer}` } }
  if (values.cloudflare_api_key) {
    // Historical workstation CLOUDFLARE_API_KEY may contain a Bearer API token.
    return { available: true, headers: values.cloudflare_email
      ? { 'X-Auth-Key': values.cloudflare_api_key, 'X-Auth-Email': values.cloudflare_email }
      : { Authorization: `Bearer ${values.cloudflare_api_key}` } }
  }
  return { available: true, headers: null }
}

let headers = token
  ? { Authorization: `Bearer ${token}` }
  : legacyKey
    ? legacyEmail
      ? { 'X-Auth-Key': legacyKey, 'X-Auth-Email': legacyEmail }
      : { Authorization: `Bearer ${legacyKey}` }
    : null

if (!headers) {
  try {
    const vault = await fromJhnVault()
    headers = vault.headers
    if (!headers) {
      console.error(vault.available
        ? 'BLOCKED: JHN instance_config has no complete Cloudflare credential; sync it from the workstation SoT.'
        : 'BLOCKED: no Cloudflare credential in environment, and JHN vault cannot be accessed without service-role configuration.')
      process.exit(2)
    }
  } catch (error) {
    console.error('BLOCKED:', error.message)
    process.exit(2)
  }
}

async function cf(path, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    headers: { ...headers, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000),
  })
  let body
  try { body = await response.json() } catch { throw Error(`Cloudflare HTTP ${response.status}, invalid JSON`) }
  if (!response.ok || !body.success) {
    const codes = (body.errors || []).map(e => e.code).join(',')
    throw Error(`Cloudflare HTTP ${response.status}, error codes ${codes || 'unspecified'}`)
  }
  return body
}

try {
  const zones = (await cf(`/zones?name=${encodeURIComponent(ZONE)}&status=active&per_page=50`)).result
  if (zones.length !== 1 || zones[0].name !== ZONE) throw Error('Cannot uniquely resolve active Cloudflare zone')
  const zone = zones[0].id
  const records = (await cf(`/zones/${zone}/dns_records?name=${encodeURIComponent(NAME)}&per_page=100`)).result
  if (records.length) {
    if (records.length !== 1 || records[0].type !== 'CNAME' || records[0].proxied !== false) {
      throw Error('CONFLICT: DNS name already has other record(s); manual review required, no changes made')
    }
    const current = records[0].content.replace(/[.]$/, '').toLowerCase()
    if (current === TARGET) {
      console.log('UNCHANGED: existing DNS-only CNAME already matches desired record')
      process.exit(0)
    }
    if (!(migrate && current === 'jhn-baronsmariani-org.netlify.app')) {
      throw Error('CONFLICT: existing CNAME target is not the fixed historical Netlify target; no changes made')
    }
    if (!apply) {
      console.log(`DRY-RUN: would migrate DNS-only CNAME ${NAME}: ${current} -> ${TARGET}`)
      process.exit(0)
    }
    const payload = { type: 'CNAME', name: NAME, content: TARGET, proxied: false, ttl: records[0].ttl === 1 ? 1 : 300 }
    const updated = (await cf(`/zones/${zone}/dns_records/${records[0].id}`, {
      method: 'PUT', body: JSON.stringify(payload),
    })).result
    if (updated.name !== NAME || updated.type !== 'CNAME' || updated.content.replace(/[.]$/, '').toLowerCase() !== TARGET || updated.proxied !== false) {
      throw Error('Provider response does not match desired migrated record; inspect zone')
    }
    console.log(`MIGRATED: ${updated.name} CNAME ${current} -> ${updated.content} (DNS-only), record id ${updated.id}`)
    process.exit(0)
  }
  if (!apply) {
    console.log(`DRY-RUN: would create DNS-only CNAME ${NAME} -> ${TARGET}`)
    process.exit(0)
  }
  const payload = { type: 'CNAME', name: NAME, content: TARGET, proxied: false, ttl: 1 }
  const created = (await cf(`/zones/${zone}/dns_records`, {
    method: 'POST', body: JSON.stringify(payload),
  })).result
  if (created.name !== NAME || created.type !== 'CNAME' || created.content.replace(/[.]$/, '').toLowerCase() !== TARGET || created.proxied !== false) {
    throw Error('Provider response does not match desired record; inspect zone')
  }
  console.log(`CREATED: ${created.name} CNAME -> ${created.content} (DNS-only), record id ${created.id}`)
} catch (error) {
  console.error('BLOCKED:', error.message)
  process.exitCode = 1
}
