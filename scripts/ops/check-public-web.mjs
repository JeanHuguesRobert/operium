import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { qualifyHttpProfile } from './http-semantics-probe.mjs'
import { probeHttps } from './hosted-browser-functional-probe.js'

const load = async path => JSON.parse(await readFile(path, 'utf8'))
async function configuredHosts(caddyRoot) {
  const paths = [resolve(caddyRoot, 'Caddyfile')]
  for (const name of ['Caddyfile.d', 'fracta2-edge-https']) {
    const dir = resolve(caddyRoot, name)
    const files = await readdir(dir)
    paths.push(...files.filter(file => file.endsWith('.caddy')).map(file => resolve(dir, file)))
  }
const hosts = new Set()
  for (const path of paths) {
    const config = await readFile(path, 'utf8')
    for (const line of config.split('\n')) {
      if (!line.trimEnd().endsWith('{')) continue
      for (const address of line.trim().slice(0, -1).trim().split(/[,\s]+/)) {
        const match = /^(?:https?:\/\/)?([\w.-]+\.(?:org|com))(?::\d+)?$/.exec(address)
        if (match) hosts.add(match[1])
      }
    }
  }
  return [...hosts].sort()
}

// Resolve the versioned peer contract locally; reports retain concrete expectations.
export async function resolveEndpointContract(url, expected) {
  if (!Object.hasOwn(expected, 'contract')) return expected
  if (expected.contract !== 'peer-health.json') throw Error('Unknown endpoint contract: ' + expected.contract)
  const contract = await load(new URL('../../profiles/peer-health.json', import.meta.url))
  if (contract.schema !== 'operium.peer-health/v1' || new URL(url).pathname !== contract.path)
    throw Error('Unexpected peer health contract or endpoint path: ' + url)
  return {
    status: contract.status,
    timeout_ms: contract.timeout_ms,
    json_equals: {
      ...contract.json_equals,
      ...Object.fromEntries(Object.values(contract.health_fields).map(path => [path, true])),
    },
  }
}

export async function probe(url, expected, fetchImpl = fetch) {
  expected = await resolveEndpointContract(url, expected)
  const options = { headers: {'User-Agent':'Operium-Public-Web/1.0'}, redirect: 'manual', signal: AbortSignal.timeout(expected.timeout_ms ?? 8000) }
  const observed = {}
  try {
    const response = await fetchImpl(url, options)
    observed.status = response.status
    if (expected.contains) observed.content_matches = (await response.text()).includes(expected.contains)
    else if (expected.json_equals) {
      try {
        const body = await response.json()
        observed.json_matches = Object.entries(expected.json_equals).every(([path, value]) =>
          path.split('.').reduce((node, key) => node && Object.hasOwn(node, key) ? node[key] : undefined, body) === value)
      } catch {
        observed.json_matches = false
      }
    } else await response.body?.cancel()
    if (expected.location) {
      const location = response.headers.get('location')
      observed.location = location && new URL(location, url).href
      if (observed.status === expected.status && observed.location === expected.location) {
        const destination = await fetchImpl(expected.location, options)
        observed.destination_status = destination.status
        await destination.body?.cancel()
      }
    }
  } catch (error) {
    observed.error = error.cause?.code || error.name
  }
  const ok = !observed.error && observed.status === expected.status &&
    observed.location === expected.location && observed.destination_status === expected.destination_status &&
    (!expected.contains || observed.content_matches) &&
    (!expected.json_equals || observed.json_matches === true)
  return { url, expected, observed, ok }
}

// Reachability of non-published inventory entries is evidence, not publication approval.
export async function observePending(host, fetchImpl = fetch) {
  const url = 'https://' + host + '/'
  try {
    const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) })
    const observed = { status: response.status }
    await response.body?.cancel()
    return { url, reachable: response.ok, observed }
  } catch (error) {
    return { url, reachable: false, observed: { error: error.cause?.code || error.name } }
  }
}

// Only aggregate listener evidence leaves this node. Never expose registry identities,
// credentials, ports or claim an authenticated desktop session from a TLS response.
export async function observeHostedBrowserBackends({
  registryPath = '/etc/operium/hosted-browser/router.json', loadRegistry = load, probeListener = probeHttps,
} = {}) {
  const unknown = reason => ({ state: 'unknown', reason, functional_session: 'unverified' })
  let registry
  try { registry = await loadRegistry(registryPath) } catch { return unknown('registry_unavailable') }
  if (registry?.version !== 1 || !Array.isArray(registry.workspaces) || registry.workspaces.length > 32 ||
      registry.workspaces.some(w => !w || typeof w.enabled !== 'boolean' || w.host !== '127.0.0.1' ||
        !Number.isInteger(w.port) || w.port < 1024 || w.port > 65535) ||
      new Set(registry.workspaces.map(w => w.port)).size !== registry.workspaces.length)
    return unknown('registry_invalid')
  const enabled = registry.workspaces.filter(w => w.enabled)
  let responsive = 0, unavailable = 0, unverified = 0
  for (let i = 0; i < enabled.length; i += 6) {
    const results = await Promise.allSettled(enabled.slice(i, i + 6).map(async w =>
      probeListener({host:'127.0.0.1', port:w.port, timeoutMs:3000, allowSelfSigned:true})))
    for (const result of results) {
      if (result.status !== 'fulfilled') unverified++
      else if (result.value?.status === 'responsive') responsive++
      else if (result.value?.status === 'failed') unavailable++
      else unverified++
    }
  }
  return {state: unavailable ? 'unavailable' : unverified ? 'unknown' : enabled.length ? 'listener_responsive' : 'no_enabled_workspaces',
    enabled:enabled.length, responsive, unavailable, unverified, functional_session:'unverified'}
}

const publicWebReportPath = '/var/lib/cogentia/state/public-web/latest.json'

async function run(args, { print = true } = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      host: { type: 'string', multiple: true, default: [] },
      url: { type: 'string', multiple: true, default: [] },
      report: { type: 'string' },
    },
  })
  if (positionals.length > 2) throw Error('Expected at most a publication profile and Caddy directory')
  const targeted = values.host.length > 0 || values.url.length > 0
  if (targeted && values.report) throw Error('A targeted check cannot replace the full report')
  const [publicationPath = '../barons-Mariani/scripts/ops/living-book-publication-profiles.json',
    caddyRoot = '/etc/caddy'] = positionals
  const profile = await load(new URL('../../profiles/public-web.json', import.meta.url))
  const publication = await load(resolve(publicationPath))
  if (publication.schema !== 'living-book.publication-profiles/v1') throw Error('Unexpected publication profile')

  const endpoints = new Map()
  const pending = { ...profile.pending }
  for (const [id, book] of Object.entries(publication.books)) {
    if (!book.canonical_host) throw Error('Missing canonical host for ' + id)
    if (profile.published_books.includes(id)) endpoints.set('https://' + book.canonical_host + '/', { status: 200 })
    else pending[book.canonical_host] = 'publication unconfirmed'
  }
  for (const id of profile.published_books) {
    if (!publication.books[id]) throw Error('Published book missing from publication profile: ' + id)
  }
  for (const [url, expected] of Object.entries(profile.endpoints)) endpoints.set(url, expected)

  const hosts = targeted ? [] : await configuredHosts(caddyRoot)
  const known = new Set([...endpoints.keys()].map(url => new URL(url).hostname))
  const unclassified = hosts.filter(host => !known.has(host) && !Object.hasOwn(pending, host) && !Object.hasOwn(profile.retired ?? {}, host))
  const retired = profile.retired ?? {}
  if (Object.keys(retired).some(host => known.has(host) || Object.hasOwn(pending, host)))
    throw Error('Retired host also classified as published or pending')
  const checks = []
  for (const host of values.host) {
    if (!known.has(host)) throw Error('No published endpoint for host: ' + host)
  }
  for (const url of values.url) {
    if (!endpoints.has(url)) throw Error('No published endpoint for URL: ' + url)
  }
  const entries = [...endpoints].filter(([url]) => !targeted ||
    values.url.includes(url) || values.host.includes(new URL(url).hostname))
  for (let index = 0; index < entries.length; index += 6) {
    checks.push(...await Promise.all(entries.slice(index, index + 6).map(([url, expected]) => probe(url, expected))))
  }
  const judgmentCases = [
    ...Object.entries(pending)
      .filter(([, state]) => state === 'publication unconfirmed')
      .map(([host]) => ({ host, reason: 'publication_unconfirmed' })),
    ...unclassified.map(host => ({ host, reason: 'configured_host_without_expected_state' })),
  ]
  const judgmentNeeded = targeted ? [] : judgmentCases.map(({ host, reason }) => ({
    key: 'public-web:qualify:' + host,
    host,
    reason,
    source: Object.hasOwn(profile.status_sources, host) ? profile.status_sources[host] : null,
    decision: 'Determine the intended publication status and, if published, the expected endpoint behavior.',
  }))
  const pendingObservations = {}
  const pendingHosts = targeted ? [] : Object.keys(pending)
  for (let index = 0; index < pendingHosts.length; index += 6) {
    const batch = pendingHosts.slice(index, index + 6)
    const observations = await Promise.all(batch.map(host => observePending(host)))
    batch.forEach((host, i) => { pendingObservations[host] = observations[i] })
  }
  const hostedBrowser = checks.some(check => check.url === 'https://browser.fractavolta.com/')
    ? await observeHostedBrowserBackends() : null
  const httpTargets=(profile.http_semantics?.targets??[]).filter(url=>!targeted||values.url.includes(url)||values.host.includes(new URL(url).hostname))
  const http_semantics=await qualifyHttpProfile(httpTargets)
  const report = { observed_at: new Date().toISOString(), checks, http_semantics,
    ...(hostedBrowser ? {hosted_browser_backends:hostedBrowser} : {}),
    pending: targeted ? {} : pending, pending_observations: pendingObservations,
    retired: targeted ? {} : retired, unclassified, judgment_needed: judgmentNeeded }
  const json = JSON.stringify(report, null, 2)
  if (values.report) {
    let previous
    try {
      previous = await load(values.report)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const old = new Map((previous?.checks ?? []).map(check => [check.url, check.ok]))
    const temp = values.report + '.' + process.pid + '.tmp'
    await writeFile(temp, json + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, values.report)
    const transitions = []
    for (const check of checks) {
      if (!check.ok && old.get(check.url) !== false)
        transitions.push({ state: 'failed', url: check.url, observed: check.observed })
      if (check.ok && old.get(check.url) === false)
        transitions.push({ state: 'recovered', url: check.url })
    }
    for (const transition of transitions) console.log('operium-public-web', JSON.stringify(transition))
  } else if (print) {
    console.log(json)
  }
  return { report, ok: checks.every(check => check.ok), detail: { checked: checks.length, failed: checks.filter(check => !check.ok).length, http_semantics: Object.fromEntries(['pass','gap','fail','inconclusive'].map(state=>[state,http_semantics.targets.filter(x=>x.state===state).length])), ...(hostedBrowser ? {hosted_browser_backends:hostedBrowser.state} : {}) } }
}

const publicationProfile = '/srv/cogentia/repos/barons-Mariani/scripts/ops/living-book-publication-profiles.json'

export async function checkPublicWebNow() {
  const { report } = await run([publicationProfile], { print: false })
  return report
}

export async function runScheduledHeartbeat() {
  await mkdir(resolve(publicWebReportPath, '..'), { recursive: true, mode: 0o700 })
  const { ok, detail } = await run([publicationProfile, '--report', publicWebReportPath])
  return { ok, detail }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = (await run(process.argv.slice(2))).ok ? 0 : 1
}
