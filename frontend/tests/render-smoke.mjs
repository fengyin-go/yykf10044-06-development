// 渲染冒烟：借助 Vite SSR 加载真实 SFC（含 @ 别名解析），用 renderToString 验证模板与运行时绑定。
import { strict as assert } from 'node:assert'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({
  root,
  server: { middlewareMode: true },
  logLevel: 'silent',
  appType: 'custom',
})

try {
  const WorkbenchView = (await vite.ssrLoadModule('/src/views/WorkbenchView.vue')).default
  for (const moduleKey of ['climate', 'stake', 'windcheck']) {
    const app = createSSRApp({
      render() {
        return h(WorkbenchView, { moduleKey })
      },
    })
    const html = await renderToString(app)
    assert.ok(html.includes('page'), `${moduleKey} 未渲染出页面结构`)
    console.log(`✓ WorkbenchView(${moduleKey}) SSR 渲染通过`)
  }

  const App = (await vite.ssrLoadModule('/src/App.vue')).default
  const Workbench = (await vite.ssrLoadModule('/src/views/WorkbenchView.vue')).default
  const Overview = (await vite.ssrLoadModule('/src/views/Overview.vue')).default
  const { createRouter, createMemoryHistory } = await vite.ssrLoadModule('vue-router')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'overview', component: Overview },
      { path: '/:moduleKey', name: 'module', component: Workbench, props: true },
    ],
  })
  const appShell = createSSRApp(App)
  appShell.use(router)
  await router.push('/')
  await router.isReady()
  const shell = await renderToString(appShell)
  assert.ok(shell.includes('复检触发单'), '侧边导航缺少复检触发单入口')
  console.log('✓ App 外壳渲染通过，导航包含「复检触发单」')
  console.log('全部 SFC 渲染冒烟通过')
} finally {
  await vite.close()
}
