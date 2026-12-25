import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { providerDispatcher } from '../provider-network.js'
import { resolveProxyForUrl } from '../../tools/net/proxy-resolver.js'

// Exercise the real resolver and provider decision without querying the host or sending traffic.
test('#553 Windows proxy exceptions select an explicit direct dispatcher only for the system proxy', () => {
  const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'RIVET_NO_SYSTEM_PROXY']
  const previous = keys.map(key => [key, process.env[key]] as const)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const exec = childProcess.execSync
  const values: Record<string, string> = {
    ProxyEnable: 'REG_DWORD    0x1',
    ProxyServer: 'REG_SZ    127.0.0.1:3067',
    ProxyOverride: 'REG_SZ    <-loopback>;<local>;localhost;*.Local;127.*;192.168.*;[::1];dev.example:443',
  }
  try {
    for (const key of keys) delete process.env[key]
    childProcess.execSync = ((cmd: string) => {
      const key = /\/v (\w+)/.exec(cmd)?.[1]
      if (!key || !values[key]) throw new Error('registry value missing')
      return `    ${key}    ${values[key]}\r\n`
    }) as typeof exec
    syncBuiltinESMExports()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const local = 'http://127.0.0.1:8793/v1'
    const system = 'http://127.0.0.1:3067'
    const direct = providerDispatcher(local, { noProxy: '*' })
    assert.ok(direct)
    for (const url of [local, 'http://[::1]/', 'http://printer/', 'http://dev.local/', 'https://dev.example/', 'http://192.168.1.3/']) {
      assert.equal(providerDispatcher(url), direct, url)
      assert.equal(resolveProxyForUrl(url), undefined)
    }
    for (const url of ['https://example.org/', 'http://dev.local.example/', 'http://dev.example/', 'http://[2001:db8::7]/']) {
      assert.equal(resolveProxyForUrl(url), system, url)
    }
    process.env.HTTP_PROXY = 'http://env.invalid:7777'
    assert.match(resolveProxyForUrl(local)!, /env\.invalid/)
    assert.match(resolveProxyForUrl(local, { proxyUrl: 'http://config.invalid:8888' })!, /config\.invalid/)
    delete process.env.HTTP_PROXY
    delete values.ProxyOverride
    assert.equal(resolveProxyForUrl(local), system)
    values.ProxyEnable = 'REG_DWORD    0x0'
    assert.equal(resolveProxyForUrl(local), undefined)
  } finally {
    Object.defineProperty(process, 'platform', platform)
    childProcess.execSync = exec
    syncBuiltinESMExports()
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
