import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const load = async path => JSON.parse(await readFile(path, 'utf8'))
const [publicationPath = '../barons-Mariani/scripts/ops/living-book-publication-profiles.json',
  caddyRoot = '/etc/caddy'] = process.argv.slice(2)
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

async function configuredHosts() {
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

async function probe(url, expected) {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(8000) }
  const observed = {}
  try {
    const response = await fetch(url, options)
    observed.status = response.status
    if (expected.contains) observed.content_matches = (await response.text()).includes(expected.contains)
    else await response.body?.cancel()
    if (expected.location) {
      const location = response.headers.get('location')
      observed.location = location && new URL(location, url).href
      if (observed.status === expected.status && observed.location === expected.location) {
        const destination = await fetch(expected.location, options)
        observed.destination_status = destination.status
        await destination.body?.cancel()
      }
    }
  } catch (error) {
    observed.error = error.cause?.code || error.name
  }
  const ok = !observed.error && observed.status === expected.status &&
    observed.location === expected.location && observed.destination_status === expected.destination_status &&
    (!expected.contains || observed.content_matches)
  return { url, expected, observed, ok }
}

const hosts = await configuredHosts()
const known = new Set([...endpoints.keys()].map(url => new URL(url).hostname))
const unclassified = hosts.filter(host => !known.has(host) && !Object.hasOwn(pending, host))
const checks = []
const entries = [...endpoints]
for (let index = 0; index < entries.length; index += 6) {
  checks.push(...await Promise.all(entries.slice(index, index + 6).map(([url, expected]) => probe(url, expected))))
}
console.log(JSON.stringify({ observed_at: new Date().toISOString(), checks, pending, unclassified }, null, 2))
process.exitCode = checks.every(check => check.ok) ? 0 : 1
