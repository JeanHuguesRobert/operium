#!/usr/bin/env node
/**
 * Credential-free Cloudflare DNS provisioner regression test.
 * The module doubles as a mock fetch preloader when MOCK_CLOUDFLARE_MODE is set.
 */
import assert from 'node:assert/strict'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const testFile = fileURLToPath(import.meta.url)
const target = join(dirname(testFile), 'provision-kys-services-dns.mjs')
const mode = process.env.MOCK_CLOUDFLARE_MODE

if (mode) {
  process.env.CLOUDFLARE_API_TOKEN = 'fixture-only-never-a-real-token'
  const site = mode.startsWith('browser-jhn-') ? 'browser-jhn' : mode.startsWith('id-') ? 'id' : mode.startsWith('lepp-') ? 'lepp' : mode.startsWith('memoires-') ? 'memoires' : mode.startsWith('corpus-') ? 'corpus' : mode === 'services' ? 'services' : mode.startsWith('orta-') ? 'orta' : mode.startsWith('cogentia-') ? 'cogentia' : mode.startsWith('corti-') ? 'corti' : mode.startsWith('2038-') ? '2038' : mode.startsWith('pertitellu-') ? 'pertitellu' : 'museum'
  const expectZone = ['corpus','browser-jhn'].includes(site) ? 'fractavolta.com' : ['museum','2038','pertitellu','memoires','lepp'].includes(site) ? 'baronsmariani.org' : 'acorsica.org'
  const expectName = site === 'browser-jhn' ? 'jeanhuguesrobert.browser.fractavolta.com' : `${site}.${expectZone}`
  const expectTarget = 'fracta.fractavolta.com'
  globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET'
    const base = 'https://api.cloudflare.com/client/v4'
    assert.ok(String(url).startsWith(base), 'only expected Cloudflare API endpoint')
    assert.equal(opts.headers.Authorization, 'Bearer fixture-only-never-a-real-token')
    const u = new URL(String(url))
    const path = u.pathname.slice('/client/v4'.length)
    if (path === '/zones' && method === 'GET') {
      assert.equal(u.searchParams.get('name'), expectZone)
      assert.equal(u.searchParams.get('status'), 'active')
      return Response.json({ success: true, result: [{ name: expectZone, id: 'fixed-fixture-zone' }] })
    }
    if (path === '/zones/fixed-fixture-zone/dns_records' && method === 'GET') {
      assert.equal(u.searchParams.get('name'), expectName)
      const result = ['id-existing','existing','cogentia-existing','corti-existing','2038-existing','pertitellu-existing','lepp-existing','corpus-existing','memoires-existing','browser-jhn-existing'].includes(mode) ? [{type:'CNAME',name:expectName,content:expectTarget+'.',proxied:false}]
        : ['id-conflict','conflict','cogentia-conflict','corti-conflict','2038-conflict','pertitellu-conflict','lepp-conflict','corpus-conflict','memoires-conflict','browser-jhn-conflict'].includes(mode) ? [{type:'CNAME',name:expectName,content:'wrong.example',proxied:false}]
        : []
      return Response.json({ success: true, result })
    }
    if (path === '/zones/fixed-fixture-zone/dns_records' && method === 'POST') {
      assert.ok(['id-apply','apply','orta-apply','cogentia-apply','corti-apply','2038-apply','pertitellu-apply','lepp-apply','corpus-apply','memoires-apply','browser-jhn-apply'].includes(mode), 'DNS mutation must occur only in apply mode')
      const body = JSON.parse(opts.body)
      assert.deepEqual(body, {type:'CNAME',name:expectName,content:expectTarget,proxied:false,ttl:1})
      return Response.json({ success: true, result: { ...body, id: 'fixture-record-id' } })
    }
    throw new Error('unexpected provider request: ' + method + ' ' + path)
  }
} else {
  const run = (mode, args = []) => spawnSync(process.execPath,
    ['--import', new URL(import.meta.url).href, target, ...args],
    { encoding: 'utf8', timeout: 8000, env: { ...process.env,
      CLOUDFLARE_API_TOKEN:'fixture-only-never-a-real-token',
      CLOUDFLARE_API_KEY:'',
      MOCK_CLOUDFLARE_MODE:mode } })
  const dry = run('dryrun', ['--site=museum'])
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /DRY-RUN: would create DNS-only CNAME museum\.baronsmariani\.org -> fracta\.fractavolta\.com/)
  const apply = run('apply', ['--site=museum','--apply'])
  assert.equal(apply.status, 0, apply.stderr)
  assert.match(apply.stdout, /CREATED: museum\.baronsmariani\.org CNAME -> fracta\.fractavolta\.com/)
  const existing = run('existing', ['--site=museum','--apply'])
  assert.equal(existing.status, 0, existing.stderr)
  assert.match(existing.stdout, /UNCHANGED: existing DNS-only CNAME/)
  const conflict = run('conflict', ['--site=museum','--apply'])
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/)
  const backward = run('services')
  assert.equal(backward.status, 0, backward.stderr)
  assert.match(backward.stdout, /services\.acorsica\.org/)
  const invalid = run('dryrun', ['--site=wildcard'])
  assert.equal(invalid.status, 2)
  assert.match(invalid.stderr, /BLOCKED: unknown DNS site/)
  const orta = run('orta-dryrun', ['--site=orta'])
  assert.equal(orta.status, 0, orta.stderr)
  assert.match(orta.stdout, /DRY-RUN: would create DNS-only CNAME orta\.acorsica\.org/)
  const ortaApply = run('orta-apply', ['--site=orta','--apply'])
  assert.equal(ortaApply.status, 0, ortaApply.stderr)
  assert.match(ortaApply.stdout, /CREATED: orta\.acorsica\.org/)
  const cogentia = run('cogentia-dryrun', ['--site=cogentia'])
  assert.equal(cogentia.status, 0, cogentia.stderr)
  assert.match(cogentia.stdout, /DRY-RUN: would create DNS-only CNAME cogentia\.acorsica\.org/)
  const cogentiaApply = run('cogentia-apply', ['--site=cogentia','--apply'])
  assert.equal(cogentiaApply.status, 0, cogentiaApply.stderr)
  assert.match(cogentiaApply.stdout, /CREATED: cogentia\.acorsica\.org/)
  const cogentiaExisting = run('cogentia-existing', ['--site=cogentia','--apply'])
  assert.equal(cogentiaExisting.status, 0, cogentiaExisting.stderr)
  assert.match(cogentiaExisting.stdout, /UNCHANGED: existing DNS-only CNAME/)
  const cogentiaConflict = run('cogentia-conflict', ['--site=cogentia','--apply'])
  assert.equal(cogentiaConflict.status, 1)
  assert.match(cogentiaConflict.stderr, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/)
  for (const [mode, args, expected, message] of [
    ['id-dryrun', ['--site=id'], 0, /DRY-RUN: would create DNS-only CNAME id\.acorsica\.org/],
    ['id-apply', ['--site=id','--apply'], 0, /CREATED: id\.acorsica\.org/],
    ['id-existing', ['--site=id','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['id-conflict', ['--site=id','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['memoires-dryrun', ['--site=memoires'], 0, /DRY-RUN: would create DNS-only CNAME memoires\.baronsmariani\.org/],
    ['memoires-apply', ['--site=memoires','--apply'], 0, /CREATED: memoires\.baronsmariani\.org/],
    ['memoires-existing', ['--site=memoires','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['memoires-conflict', ['--site=memoires','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['browser-jhn-dryrun', ['--site=browser-jhn'], 0, /DRY-RUN: would create DNS-only CNAME jeanhuguesrobert\.browser\.fractavolta\.com/],
    ['browser-jhn-apply', ['--site=browser-jhn','--apply'], 0, /CREATED: jeanhuguesrobert\.browser\.fractavolta\.com/],
    ['browser-jhn-existing', ['--site=browser-jhn','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['browser-jhn-conflict', ['--site=browser-jhn','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['corpus-dryrun', ['--site=corpus'], 0, /DRY-RUN: would create DNS-only CNAME corpus\.fractavolta\.com/],
    ['corpus-apply', ['--site=corpus','--apply'], 0, /CREATED: corpus\.fractavolta\.com/],
    ['corpus-existing', ['--site=corpus','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['corpus-conflict', ['--site=corpus','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['corti-dryrun', ['--site=corti'], 0, /DRY-RUN: would create DNS-only CNAME corti\.acorsica\.org/],
    ['corti-apply', ['--site=corti','--apply'], 0, /CREATED: corti\.acorsica\.org/],
    ['corti-existing', ['--site=corti','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['corti-conflict', ['--site=corti','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['pertitellu-dryrun', ['--site=pertitellu'], 0, /DRY-RUN: would create DNS-only CNAME pertitellu\.baronsmariani\.org/],
    ['pertitellu-apply', ['--site=pertitellu','--apply'], 0, /CREATED: pertitellu\.baronsmariani\.org/],
    ['pertitellu-existing', ['--site=pertitellu','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['pertitellu-conflict', ['--site=pertitellu','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['lepp-dryrun', ['--site=lepp'], 0, /DRY-RUN: would create DNS-only CNAME lepp\.baronsmariani\.org/],
    ['lepp-apply', ['--site=lepp','--apply'], 0, /CREATED: lepp\.baronsmariani\.org/],
    ['lepp-existing', ['--site=lepp','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['lepp-conflict', ['--site=lepp','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
    ['2038-dryrun', ['--site=2038'], 0, /DRY-RUN: would create DNS-only CNAME 2038\.baronsmariani\.org/],
    ['2038-apply', ['--site=2038','--apply'], 0, /CREATED: 2038\.baronsmariani\.org/],
    ['2038-existing', ['--site=2038','--apply'], 0, /UNCHANGED: existing DNS-only CNAME/],
    ['2038-conflict', ['--site=2038','--apply'], 1, /CONFLICT: existing CNAME target is not the fixed historical Netlify target/],
  ]) {
    const result = run(mode, args)
    assert.equal(result.status, expected, result.stderr)
    assert.match(result.stdout + result.stderr, message)
  }
  console.log('PASS: 44 Cloudflare DNS provisioner fixtures; no external API calls')
}
