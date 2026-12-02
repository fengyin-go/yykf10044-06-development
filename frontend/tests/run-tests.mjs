// 用 esbuild 把测试入口连同 src 业务代码打包成临时 ESM 再执行，复用 vite 的 @ 别名。
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { rm } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.windcheck-test.bundle.mjs')

await build({
  entryPoints: [path.join(root, 'tests', 'windcheck.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'warning',
  alias: { '@': path.join(root, 'src') },
})

try {
  await import(outfile)
} finally {
  await rm(outfile, { force: true })
}
