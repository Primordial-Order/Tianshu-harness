import assert from 'node:assert/strict'
import { test } from 'node:test'
import worker from './worker.js'

const mirror = 'https://mirror.example/tianshu'
const upstream = 'https://github.com/Primordial-Order/Tianshu-harness'
const latest = `${upstream}/releases/latest/download/latest.json`
const asset = '/releases/download/v3.37.4/Tianshu_3.37.4_x64-setup.exe'
const request = path => worker.fetch(new Request(mirror + path))

for (const owner of ['previous-owner', 'Primordial-Order']) {
  test(`maps ${owner} platform links to the mirror, fetching only from the organization`, async t => {
    const url = `https://github.com/${owner}/Tianshu-harness${asset}`
    const manifest = {
      version: '3.37.4', notes: `See ${url}`, pub_date: '2026-10-31T04:26:04Z',
      platforms: { 'windows-x86_64': { url, signature: 'signed', metadata: { url } } },
    }
    const fetch = t.mock.method(globalThis, 'fetch', async target =>
      target === latest ? Response.json(manifest) : new Response('package'))
    const response = await request('/latest.json')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const result = await response.json()
    assert.deepEqual(result, {
      ...manifest, platforms: { 'windows-x86_64': { url: mirror + asset, signature: 'signed', metadata: { url } } },
    })
    const download = await worker.fetch(new Request(result.platforms['windows-x86_64'].url))
    assert.equal(await download.text(), 'package')
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [latest, upstream + asset])
  })
}

test('leaves unrelated URLs, mismatched tags and unapproved filenames unchanged', async t => {
  const urls = [
    upstream.replace('github.com', 'github.com.example') + asset,
    upstream.replace('https:', 'http:') + asset,
    upstream.replace('Tianshu-harness', 'other-project') + asset,
    upstream + asset.replace('/v3.37.4/', '/v3.37.5/'),
    upstream + asset.replace('setup.exe', 'setup.zip'),
    upstream + asset + '?other=1',
  ]
  const manifest = { version: '3.37.4', platforms: Object.fromEntries(urls.map((url, i) => [i, { url }])) }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(manifest))
  assert.deepEqual(await (await request('/latest.json')).json(), manifest)
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [latest])
})

test('rejects invalid release paths without fetching and keeps runtime downloads working', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('runtime'))
  for (const path of [
    asset.replace('/v3.37.4/', '/other/'),
    asset.replace('Tianshu_', 'Tianshu_nested/'),
    asset.replace('Tianshu_', 'Tianshu_nested%2F'),
    asset.replace('setup.exe', 'setup.zip'),
  ]) {
    assert.equal((await request(path)).status, 403)
  }
  assert.equal(fetch.mock.callCount(), 0)
  const runtime = '/releases/download/runtime-v3.37.4/tianshu-runtime-3.37.4-linux-x64.tar.gz'
  for (const path of [runtime, runtime + '.sha256']) {
    assert.equal((await request(path)).status, 200)
  }
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [upstream + runtime, upstream + runtime + '.sha256'])
})
