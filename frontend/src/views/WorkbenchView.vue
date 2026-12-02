<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button v-if="meta.creatable !== false" class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-if="meta.editable !== false"
              class="link"
              type="button"
              :data-testid="`edit-${row.id}`"
              @click="openEdit(row)"
            >
              更正
            </button>
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据<template v-if="meta.creatable !== false">，可先登记{{ meta.entity }}</template>
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>{{ editingId === null ? `登记${meta.entity}` : `更正${meta.entity}` }}</h3>
        <label v-for="field in editableFields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="formValues[field]" :data-testid="`form-${field}`" :required="requiredFormFields.includes(field)" />
        </label>
        <p v-if="editingId !== null && readonlyFields.size" class="page-desc">
          只读字段不在表单中：{{ [...readonlyFields].join('、') }}，更正时保留原值。
        </p>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="submitting">
            {{ submitting ? '提交中…' : editingId === null ? '确认登记' : '保存更正' }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="showComplete" class="modal-backdrop" data-testid="complete-modal">
      <form class="modal" @submit.prevent="submitComplete">
        <h3>办结触发单 {{ completeRow?.["触发单号"] }}</h3>
        <p class="page-desc">
          观测时段 {{ completeRow?.["观测时段"] }} ｜ 采用实测 {{ completeRow?.["采用实测"] }} ｜ 原实测快照存档不可改写
        </p>
        <label class="create-field">
          <span>受检部件</span>
          <input v-model="completeValues.受检部件" data-testid="complete-受检部件" required />
        </label>
        <label class="create-field">
          <span>复检结论</span>
          <input v-model="completeValues.复检结论" data-testid="complete-复检结论" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showComplete = false">取消</button>
          <button class="btn primary" data-testid="submit-complete" type="submit" :disabled="submitting">
            {{ submitting ? '提交中…' : '确认办结并回写气候记录' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  updateEntry,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { domainFor } from '@/domain'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const showComplete = ref(false)
const submitting = ref(false)
const editingId = ref<number | null>(null)
const formValues = ref<Record<string, string>>({})
const completeRow = ref<EntryRow | null>(null)
const completeValues = ref<Record<string, string>>({ 受检部件: '', 复检结论: '' })
const readonlyFields = new Set(meta.readonlyFields ?? [])
const editableFields = meta.fields.filter((field) => !readonlyFields.has(field))
// 必填以领域校验为准（如气候记录阵风风级允许留空，留空观测不能当实测）。
const requiredFormFields = (domainFor(meta.key).REQUIRED_FIELDS ?? []).filter((field: string) => !readonlyFields.has(field))
const pendingStatus = meta.pendingStatus ?? meta.statuses[1]
const doneStatus = meta.doneStatus ?? meta.statuses[meta.statuses.length - 1]
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === pendingStatus).length },
  { label: meta.metrics[2], value: rows.value.filter((row) => String(row.status) === doneStatus).length },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  editingId.value = null
  formValues.value = Object.fromEntries(editableFields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

function openEdit(row: EntryRow) {
  editingId.value = Number(row.id)
  formValues.value = Object.fromEntries(editableFields.map((field) => [field, String(row[field] ?? '')]))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  submitting.value = true
  errorMessage.value = ''
  try {
    const result = editingId.value === null
      ? await createEntry(meta.key, formValues.value)
      : await updateEntry(meta.key, editingId.value, formValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '保存失败'
  } finally {
    submitting.value = false
  }
}

function runAction(action: string, row: EntryRow) {
  if (meta.key === 'windcheck' && action === '办结检查') {
    completeRow.value = row
    completeValues.value = { 受检部件: String(row["受检部件"] ?? ''), 复检结论: '' }
    errorMessage.value = ''
    showComplete.value = true
    return
  }
  void doAction(action, row, {})
}

async function submitComplete() {
  if (!completeRow.value) return
  submitting.value = true
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(completeRow.value.id), '办结检查', completeValues.value)
    if (!result.ok) throw new Error(result.message)
    showComplete.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '办结失败'
  } finally {
    submitting.value = false
  }
}

async function doAction(action: string, row: EntryRow, values: Record<string, string>) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action, values)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
