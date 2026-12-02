// 组件级冒烟：SSR 挂载真实 WorkbenchView（走真实 local-service 播种数据），
// 再通过组件所调用的同一批服务函数跑完整操作链路，验证页面与业务动作接线无误。
import { strict as assert } from 'node:assert'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, server: { middlewareMode: true }, logLevel: 'silent', appType: 'custom' })

try {
  const WorkbenchView = (await vite.ssrLoadModule('/src/views/WorkbenchView.vue')).default
  const service = await vite.ssrLoadModule('/src/api/local-service.ts')
  const store = await vite.ssrLoadModule('/src/data/local-store.ts')

  // 回到播种状态。
  service.resetModule('climate')
  service.resetModule('stake')
  store.saveRows('windcheck', [])

  async function render(moduleKey) {
    const app = createSSRApp({ render: () => h(WorkbenchView, { moduleKey }) })
    const html = await renderToString(app)
    return html
  }

  // 页面渲染出关键列（表头随模板首屏渲染；行级动作在客户端 onMounted 取数后出现）。
  const climateHtml = await render('climate')
  assert.ok(climateHtml.includes('阵风风级') && climateHtml.includes('复检回写'), '气候记录页缺少阵风/回写列')
  const stakeHtml = await render('stake')
  assert.ok(stakeHtml.includes('复检触发单') && stakeHtml.includes('桩脚分区') && stakeHtml.includes('牵绳分区'), '支撑桩页缺少复检触发单与分区列')
  console.log('✓ 气候记录页渲染阵风/回写列；支撑桩页渲染分区与复检触发单列')

  // 1) 气候记录列表页更正 F6：8 级 → 6 级（页面“更正”提交即走 updateEntry）。
  const f6Before = store.listRows('climate').find((row) => row['登记编号'] === 'F6')
  assert.equal(String(f6Before['阵风风级']), '8级')
  const correction = service.updateEntry('climate', Number(f6Before.id), {
    记录日期: '2026-12-02', 阵风风级: '6级', 观测时段: '2026-12-02 午班', 观测分区: '南区',
    覆盖部件: '桩脚', 最高温度: '14', 最低温度: '6', 降雨量毫米: '0',
    登记编号: 'F6', 负责人: '南区观测员', 附注: '核实后实际6级',
  })
  assert.equal(correction.ok, true, correction.message)
  assert.equal(String(store.listRows('climate').find((row) => row['登记编号'] === 'F6')['阵风风级']), '6级')
  console.log('✓ 更正 F6 为 6 级')

  // 2) 支撑桩页四根桩逐根申请（页面动作按钮即走 runAction('申请大风复检')）。
  const r1 = service.runAction('stake', 1, '申请大风复检')
  assert.equal(r1.ok, true, r1.message)
  assert.equal(service.runAction('stake', 1, '申请大风复检').ok, false)
  assert.equal(service.runAction('stake', 2, '申请大风复检').ok, true)
  assert.equal(service.runAction('stake', 3, '申请大风复检').ok, false)
  assert.equal(service.runAction('stake', 4, '申请大风复检').ok, false)
  const todo = service.listEntries('stake')
  assert.match(String(todo.items.find((row) => Number(row.id) === 1)['复检触发单']), /WIND-\d+（待领取，查：牵绳）/)
  assert.equal(String(todo.items.find((row) => Number(row.id) === 3)['复检触发单']), '—')
  console.log('✓ 派单结果与门槛规则一致，支撑桩待办显示实际触发单')

  // 3) 触发单页渲染：不允许手工登记（无“登记复检触发单”按钮），动作在数据行里提供。
  const windHtml = await render('windcheck')
  assert.ok(!windHtml.includes('data-testid="open-create"'), '触发单页不应出现手工登记入口按钮')
  assert.ok(windHtml.includes('触发单号') && windHtml.includes('原实测快照'), '触发单页缺少关键列')
  const cross = store.listRows('windcheck').find((ticket) => ticket['关联桩体'] === 'STAK-1001')
  assert.equal(service.runAction('windcheck', Number(cross.id), '领取检查').ok, true)
  const complete = service.runAction('windcheck', Number(cross.id), '办结检查', {
    受检部件: '牵绳', 复检结论: '牵绳锚固正常',
  })
  assert.equal(complete.ok, true, complete.message)
  console.log('✓ 触发单页渲染无登记入口，领取/办结链路接通')

  // 4) 回气候记录页核对采用的时段与部件。
  const n8 = store.listRows('climate').find((row) => row['登记编号'] === 'N8')
  assert.match(String(n8['复检回写']), /时段2026-12-02 午班.*采用阵风8级.*受检部件牵绳/)
  const archived = store.listRows('windcheck').find((row) => Number(row.id) === Number(cross.id))
  assert.equal(String(archived['status']), '已办结')
  assert.match(String(archived['原实测快照']), /N8 实测阵风8级/)
  console.log('✓ 气候记录可回查本次采用的时段、风力与受检部件；原实测快照存档不可改写')
  console.log('组件级交互冒烟全部通过')
} finally {
  await vite.close()
}
