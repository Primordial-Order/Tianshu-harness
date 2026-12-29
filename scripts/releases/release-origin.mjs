import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { ATOMGIT_REPO, configureReleaseRepositories, validateCatalog } from './catalog.mjs'
import { digest } from './update-control.mjs'

// Before the transfer both mirrors published this identical catalog. Resolve the
// repositories from those exact bytes, never from an arbitrary incoming URL.
export const publishedSHA = '02cbd2447748eee477f1618f99ce5d556007d6402536f2eef2048e3490dd6d3f'
export const workspaceSHA = 'fac3fa1f40ab123d3f7806eaa1499fdcf61c0a916c5008465f74fd89d42a7157'
const urls = [
  'https://tianshu-update.oss-cn-hangzhou.aliyuncs.com/tianshu/v3.37.4/release-catalog.json',
  'https://github.com/Primordial-Order/Tianshu-harness/releases/download/v3.37.4/release-catalog.json',
]

export function mirrorRepository(catalog) {
  const url = catalog.artifacts?.find(asset => asset.sources?.atomgit)?.sources.atomgit.url
  if (!url) return undefined
  const match = new URL(url).pathname.match(/^\/api\/v5\/repos\/([\w-]+\/Tianshu-harness)\//)
  if (!match) throw new Error('Unexpected AtomGit release path')
  return match[1]
}

export function bindPublishedCatalog(bytes) {
  if (digest(bytes) !== publishedSHA) throw new Error('Historical catalog hash mismatch')
  const catalog = JSON.parse(bytes)
  const github = new URL(catalog.releaseNotesUrl).pathname.split('/').slice(1, 3).join('/')
  configureReleaseRepositories({ github, atomgit: mirrorRepository(catalog) })
  validateCatalog(catalog)
  if (digest(workspaceCatalog(catalog)) !== workspaceSHA) throw new Error('Historical workspace projection mismatch')
  return bytes
}

// This projection is used only for the public v3.37.4 checkout. The three
// mirror routes stay in the original catalog consumed by installed clients.
export function workspaceCatalog(published) {
  const catalog = structuredClone(published)
  const base = `https://github.com/Primordial-Order/Tianshu-harness/releases/download/v${catalog.version}`
  catalog.releaseNotesUrl = `${base}/release-notes.json`
  for (const asset of catalog.artifacts) {
    asset.sources.github.url = `${base}/${asset.fileName}`
    delete asset.sources.atomgit
  }
  return Buffer.from(JSON.stringify(catalog, null, 2) + '\n')
}

// Full checkouts already have the original blob. Shallow clones and source
// archives can retrieve it through either fixed public release endpoint.
let original
export async function ensureReleaseRepositories() {
  if (!ATOMGIT_REPO) await loadReleaseOrigin()
}

export async function loadReleaseOrigin() {
  if (original) return original
  try {
    const bytes = execFileSync('git', ['cat-file', 'blob', '34f0da7a71a1f8b1393f4e5833971fc28eb35af8'],
      { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
    if (digest(bytes) === publishedSHA) original = bindPublishedCatalog(bytes)
  } catch { /* no local copy */ }
  if (original) return original
  const { readRemote } = await import('./publish-update-control.mjs')
  for (const url of urls) {
    try {
      const bytes = await readRemote(url)
      if (!bytes || digest(bytes) !== publishedSHA) continue
      original = bindPublishedCatalog(bytes)
      return original
    } catch { /* try the other pinned source */ }
  }
  throw new Error('Cannot verify the v3.37.4 release origin from Git, OSS or GitHub')
}

// Only the checked-in presentation of this release differs. Never publish its
// normalized URLs in place of the controlled, byte-for-byte original.
export async function publicationBytes(path) {
  const bytes = readFileSync(path)
  return digest(bytes) === workspaceSHA ? loadReleaseOrigin() : bytes
}
