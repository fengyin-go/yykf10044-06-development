/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
  // 统计卡片对应的状态：待办状态与终态（缺省取 statuses[1] 与最后一个状态）。
  pendingStatus?: string
  doneStatus?: string
  // 允许在列表页手工登记（false 时只由业务动作生成，例如复检触发单）。
  creatable?: boolean
  // 允许在列表页手工更正（false 时只随动作流转，触发单存档不可改写）。
  editable?: boolean
  // 只读/派生字段：登记与更正表单不展示，保存时保留原值（如复检回写、触发单引用）。
  readonlyFields?: string[]
  // 不走通用状态流转、由 local-service 定制处理的动作。
  customActions?: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
