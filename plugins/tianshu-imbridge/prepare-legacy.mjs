import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('.', import.meta.url))
const output = resolve(process.argv[2] || 'dist-v3')
const json = file => JSON.parse(readFileSync(join(source, file), 'utf8'))
const pkg = json('package.json')
const manifest = json('tianshu.plugin.json')
if (manifest.version !== pkg.version || manifest.id !== pkg.name) throw new Error('Plugin identity mismatch')

// Refuse to overwrite an existing installation or its channel settings.
mkdirSync(output)
for (const file of ['legacy.js', 'impl.js', 'runtime.js', 'lib', 'tools/weixin-bind.mjs',
  'package-lock.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  cpSync(join(source, file), join(output, file), { recursive: true, force: false, errorOnExist: true,
    filter: path => path !== join(source, 'lib', 'vendor') })
}
pkg.tianshu = {
  name: manifest.id,
  version: manifest.version,
  description: manifest.description,
  entry: 'legacy.js',
  tools: manifest.contributes.tools,
  permissions: manifest.permissions,
}
delete pkg.scripts
writeFileSync(join(output, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', { flag: 'wx' })
console.log(output)
