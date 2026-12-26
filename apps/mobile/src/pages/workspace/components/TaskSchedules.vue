<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppDateTimePicker from '@/components/AppDateTimePicker.vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AttachmentPreview from '@/components/AttachmentPreview.vue'
import AttachmentStrip from '@/components/AttachmentStrip.vue'
import { useAttachments } from '@/composables/useAttachments'
import type { WorkspaceEffect } from '@/store/preferences'
// #ifdef H5
import {
  captureBrowserTransfer,
  readBrowserTransfer,
} from '@/services/browserTransfer'
// #endif
import { attachmentLimits } from '@coder/protocol/attachments'
import type { CliProvider } from '@coder/protocol/apiConnections'
import type { RemoteAttachment } from '@coder/protocol/remote'
import {
  taskScheduleDateLimit,
  usesChinaCalendar,
} from '@coder/protocol/taskSchedule'
import type {
  TaskSchedule,
  TaskScheduleList,
  TaskScheduleRun,
  TaskScheduleValues,
} from '@coder/protocol/taskSchedule'
import { identifier } from './assistant/useAssistant'

const props = withDefaults(
  defineProps<{
    open: boolean
    available?: boolean
    connected: boolean
    agentKey: string
    effect: WorkspaceEffect
    blockedProvider?: CliProvider
    request: (action: string, input?: unknown) => Promise<unknown>
  }>(),
  { available: true, blockedProvider: undefined },
)
const emit = defineEmits<{ close: []; openRun: [threadId: string] }>()
const list = ref<TaskScheduleList>()
const busy = ref(false)
const error = ref('')
const form = ref<{
  id: string
  revision?: number
  name: string
  text: string
  datetime: string
  repeat: TaskScheduleValues['repeat']
  dates: { id: string; value: string }[]
  attachments: RemoteAttachment[]
}>()
const drafts = useAttachments()
const taskInput = ref<HTMLElement | { $el: HTMLElement }>()
const readingPaste = ref(false)
const prepared = ref<RemoteAttachment[]>()
const preview = ref<{ source: string; name: string }>()
const formFiles = computed(() => [
  ...(form.value?.attachments ?? []),
  ...drafts.files.value,
])
const taskPlaceholder = computed(() => {
  // #ifdef H5
  if (list.value?.attachmentScope) {
    return '可直接在任务输入框粘贴图片和文件'
  }
  // #endif

  return '汇总昨天的项目更新，保存到工作目录。'
})
const expanded = ref('')
const deleting = ref<TaskSchedule>()
const repeats = {
  once: '仅一次',
  daily: '每天',
  weekly: '每周',
  workday: '法定工作日',
  holiday: '节假日',
  custom: '自定义日期时间',
} as const
const repeatOptions = computed(() =>
  (Object.keys(repeats) as TaskScheduleValues['repeat'][]).filter((value) =>
    value === 'custom'
      ? list.value?.customDates
      : !usesChinaCalendar(value) || list.value?.calendarYears?.length,
  ),
)
const states: Record<TaskScheduleRun['state'], string> = {
  starting: '正在提交',
  queued: '已排队',
  running: '执行中',
  completed: '已完成',
  failed: '执行失败',
}
const title = computed(() =>
  form.value
    ? form.value.revision
      ? '编辑定时任务'
      : '新建定时任务'
    : '定时任务',
)
const effectClasses = computed(() => ({
  'omni-effects': props.effect !== 'default',
  'omni-effects-glass': props.effect === 'glass' || props.effect === 'crystal',
  'omni-effects-crystal': props.effect === 'crystal',
}))
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
let generation = 0
let readRevision = 0

/** 取消没有随任务保存的上传，释放本地草稿。 */
function clearDraft() {
  cancelPrepared()

  drafts.clear()

  preview.value = undefined

  readingPaste.value = false
}

/** 读取当前电脑的任务，连接切换后忽略旧结果。 */
async function refresh() {
  if (!props.open || !props.connected || !props.available || busy.value) {
    return
  }
  const current = generation
  const revision = ++readRevision

  try {
    const result = (await props.request(
      'taskSchedules.list',
    )) as TaskScheduleList

    if (current === generation && revision === readRevision && !busy.value) {
      if (!list.value) {
        error.value = ''
      }

      list.value = result
    }
  } catch (cause) {
    if (current === generation && !list.value) {
      error.value = (cause as Error).message
    }
  }
}

watch(
  () => [props.open, props.connected, props.agentKey, props.available] as const,
  (current, previous, cleanup) => {
    generation++

    busy.value = false

    readingPaste.value = false

    if (previous && current[2] !== previous[2]) {
      prepared.value = undefined
    }

    if (
      !previous ||
      !current[0] ||
      current[0] !== previous[0] ||
      current[2] !== previous[2] ||
      current[3] !== previous[3]
    ) {
      clearDraft()

      list.value = undefined

      form.value = undefined

      deleting.value = undefined

      expanded.value = ''

      error.value = ''
    }

    if (!props.open || !props.connected || !props.available) {
      prepared.value = undefined

      return
    }

    void refresh()
    const timer = setInterval(refresh, 2000)

    cleanup(() => clearInterval(timer))
  },
  { immediate: true },
)

/** 在原面板打开编辑表单。
 * @param task 要修改的计划，省略时新建。
 */
function edit(task?: TaskSchedule) {
  const repeat = task?.repeat || 'once'
  const dates = task?.dates?.filter((at) => at > Date.now()) ?? []
  const moment = new Date(
    dates[0] ??
      (task?.at && task.at > Date.now()
        ? task.at
        : task?.nextAt && task.nextAt > Date.now()
          ? task.nextAt
          : Date.now() + 3600000),
  )

  clearDraft()

  error.value = ''

  form.value = {
    id: task?.id || identifier(),
    revision: task?.revision,
    name: task?.name || '',
    text: task?.text || '',
    datetime: formatInputDate(moment, repeat),
    repeat,
    dates: dates.slice(1).map((at) => ({
      id: identifier(),
      value: formatInputDate(new Date(at), repeat),
    })),
    attachments: [...(task?.attachments ?? [])],
  }
}

function formatInputDate(moment: Date, repeat: TaskScheduleValues['repeat']) {
  const offset = usesChinaCalendar(repeat) ? 480 : -moment.getTimezoneOffset()

  return new Date(+moment + offset * 60000).toISOString().slice(0, 16)
}

function addDate() {
  if (!form.value || form.value.dates.length >= taskScheduleDateLimit - 1) {
    return
  }

  form.value.dates.push({ id: identifier(), value: '' })
}

/** 提交计划修改，失败时保留当前操作和表单。
 * @param action 计划操作。
 * @param input 服务端验证的参数。
 */
async function submit(action: string, input: object | (() => Promise<object>)) {
  if (busy.value || !props.connected || !props.available) {
    return
  }
  const current = generation

  readRevision++

  busy.value = true

  error.value = ''

  try {
    const payload = typeof input === 'function' ? await input() : input

    if (generation !== current) {
      return
    }
    const result = (await props.request(
      'taskSchedules.' + action,
      payload,
    )) as TaskScheduleList

    if (generation !== current) {
      return
    }

    list.value = result

    prepared.value = undefined

    clearDraft()

    form.value = undefined

    deleting.value = undefined
  } catch (cause) {
    if (generation === current) {
      error.value = (cause as Error).message

      if (
        error.value === '附件已失效，请移除后重新选择' &&
        prepared.value?.length
      ) {
        cancelPrepared()

        error.value = '附件上传已失效，重新保存会再次上传'
      }
    }
  } finally {
    if (generation === current) {
      busy.value = false
    }
  }
}

/** 将表单里的本地日期时间转换成一次确定的时间。 */
function save() {
  if (!form.value || readingPaste.value) {
    return
  }
  const { id, revision, name, text, datetime, repeat, attachments } = form.value
  const times = [
    datetime,
    ...(repeat === 'custom' ? form.value.dates.map(({ value }) => value) : []),
  ]
  const dates = times.map((value) =>
    value.length === 16
      ? Date.parse(value + (usesChinaCalendar(repeat) ? '+08:00' : ''))
      : NaN,
  )

  dates.sort((a, b) => a - b)

  if (
    !name.trim() ||
    (!text.trim() && !formFiles.value.length) ||
    dates.some((at) => !Number.isFinite(at) || at <= Date.now())
  ) {
    error.value = '请填写名称、添加任务内容或附件，并选择未来的执行时间'

    return
  }

  if (new Set(dates).size !== dates.length) {
    error.value = '请为自定义任务选择不同的执行时间'

    return
  }

  if (
    formFiles.value.length > attachmentLimits.count ||
    formFiles.value.reduce((sum, file) => sum + file.size, 0) >
      attachmentLimits.totalBytes
  ) {
    error.value = '最多 8 个附件，总计不超过 50 MB'

    return
  }
  const scope = list.value?.attachmentScope
  const current = generation

  void submit(revision ? 'update' : 'create', async () => {
    if (scope && drafts.files.value.length && !prepared.value) {
      const uploaded = await drafts.prepare(scope)

      if (current === generation) {
        prepared.value = uploaded
      }
    }

    return {
      id,
      revision,
      name,
      text,
      at: dates[0],
      repeat,
      ...(repeat === 'custom' && { dates }),
      ...(scope && {
        attachmentIds: [...attachments, ...(prepared.value ?? [])].map(
          ({ id }) => id,
        ),
      }),
    }
  })
}

// #ifdef H5
watch(taskInput, (input, _, onCleanup) => {
  const element = input && '$el' in input ? input.$el : input

  // uni-app 的多行输入框包装了原生 textarea，直接接收剪贴板事件。
  element?.addEventListener('paste', pasteAttachments, true)

  onCleanup(() => element?.removeEventListener('paste', pasteAttachments, true))
})

/** 粘贴剪贴板实际提供的附件，保留普通文字的原生输入。
 * @param event 浏览器的剪贴板事件。
 */
async function pasteAttachments(event: ClipboardEvent) {
  const clipboard = event.clipboardData

  if (
    !clipboard ||
    !list.value?.attachmentScope ||
    !props.connected ||
    busy.value ||
    readingPaste.value ||
    !form.value
  ) {
    return
  }
  const transfer = captureBrowserTransfer(clipboard)
  const text = clipboard.getData('text/plain')
  const copiedImage =
    new RegExp('<img[\\s>]', 'i').test(clipboard.getData('text/html')) ||
    clipboard.getData('DownloadURL').startsWith('image/')

  transfer.images = transfer.images.filter(
    ({ url }) =>
      url.startsWith('data:image/') ||
      (copiedImage && new RegExp('^(https?://|blob:)', 'i').test(url)),
  )

  if (!transfer.files.length && !transfer.images.length) {
    if (new RegExp('^file:', 'im').test(clipboard.getData('text/uri-list'))) {
      error.value = '浏览器只提供了文件路径，未提供可粘贴的文件'
    }

    return
  }

  if (!text || transfer.images.some(({ url }) => url === text.trim())) {
    event.preventDefault()
  }
  const id = form.value.id
  const current = generation

  readingPaste.value = true

  error.value = ''

  try {
    const files = await readBrowserTransfer(transfer)

    if (current === generation && form.value?.id === id) {
      const count = drafts.files.value.length

      drafts.addBrowser(files)

      if (drafts.files.value.length !== count) {
        cancelPrepared()
      }
    }
  } catch (cause) {
    if (current === generation && form.value?.id === id) {
      error.value = (cause as Error).message
    }
  } finally {
    if (current === generation && form.value?.id === id) {
      readingPaste.value = false
    }
  }
}
// #endif

function cancelPrepared() {
  const scope = list.value?.attachmentScope

  if (scope && props.connected) {
    for (const file of prepared.value ?? []) {
      void props
        .request('attachment.cancel', { projectId: scope, id: file.id })
        .catch(() => {})
    }
  }

  prepared.value = undefined
}

function removeFile(key: string) {
  if (busy.value || !form.value) {
    return
  }

  if (form.value.attachments.some(({ id }) => id === key)) {
    form.value.attachments = form.value.attachments.filter(
      ({ id }) => id !== key,
    )
  } else {
    drafts.remove(key)

    cancelPrepared()
  }
}

function previewFile(key: string) {
  const file = drafts.files.value.find((item) => item.key === key)

  if (file?.preview) {
    preview.value = { source: file.preview, name: file.name }
  }
}

const needsLogin = (task: TaskScheduleList['tasks'][number]) =>
  Boolean(
    props.blockedProvider &&
    (!task.provider || task.provider === props.blockedProvider),
  )

/** 打开当前任务的删除确认。
 * @param task 待删除任务及其版本。
 */
function confirmDelete(task: TaskSchedule) {
  deleting.value = task

  error.value = ''
}

/** 返回列表或关闭任务面板。 */
function close() {
  if (busy.value) {
    return
  }

  if (deleting.value) {
    deleting.value = undefined

    error.value = ''
  } else if (form.value) {
    clearDraft()

    form.value = undefined

    error.value = ''
  } else {
    emit('close')
  }
}

/** 格式化当前设备的本地时间。
 * @param at 要显示的时间。
 */
function formatTime(at: number) {
  return new Date(at).toLocaleString('zh-CN', { hour12: false })
}

defineExpose({ close })
</script>

<template>
  <AppFormDialog
    :visible="open"
    :title="title"
    :busy="busy"
    :escape-enabled="!deleting"
    :inert="deleting ? true : undefined"
    placement="right"
    :class="effectClasses"
    style="--app-form-dialog-drawer-width: 600px"
    @close="close"
  >
    <view class="schedule-panel">
      <text class="schedule-note">电脑端在小 R 工作目录执行</text>
      <text v-if="!connected" role="status"
        >电脑未连接，请先连接电脑后使用定时任务。</text
      >
      <text v-else-if="!available" role="status"
        >电脑端暂不支持定时任务或模块未启动，请更新并重启电脑端；仍不可用时，请检查电脑端日志。</text
      >
      <text v-if="error && !deleting" class="schedule-error" role="alert">{{
        error
      }}</text>

      <view v-if="form" class="schedule-form">
        <label
          >任务名称<input
            v-model="form.name"
            class="workspace-surface-control schedule-input"
            maxlength="80"
            placeholder="整理项目笔记"
        /></label>
        <view class="schedule-datetime">
          <text>日期和时间</text>
          <AppDateTimePicker
            v-model="form.datetime"
            :disabled="busy"
            :effect="effect"
          />
        </view>
        <text v-if="usesChinaCalendar(form.repeat)" class="schedule-note"
          >按北京时间和国务院放假调休安排执行。已收录
          {{ list?.calendarYears?.join('、') }} 年。</text
        >
        <text
          v-else-if="list?.timeZone && list.timeZone !== localZone"
          class="schedule-note"
          >首次时间按此设备显示，重复任务按电脑时区
          {{ list.timeZone }} 执行。</text
        >
        <view class="schedule-actions schedule-repeat" aria-label="重复频率">
          <button
            v-for="value in repeatOptions"
            :key="value"
            type="button"
            class="schedule-button workspace-surface-control"
            :class="{ 'workspace-selection-surface': form.repeat === value }"
            :aria-pressed="form.repeat === value"
            :disabled="busy"
            @click="form.repeat = value"
          >
            {{ repeats[value] }}
          </button>
        </view>
        <view
          v-if="form.repeat === 'custom'"
          class="schedule-datetime schedule-custom"
        >
          <text class="schedule-note">每个选定时间执行一次。</text>
          <view
            v-for="(item, index) in form.dates"
            :key="item.id"
            class="schedule-custom-date"
          >
            <AppDateTimePicker
              v-model="item.value"
              :label="'执行时间 ' + (index + 2)"
              :disabled="busy"
              :effect="effect"
              compact
            />
            <button
              class="schedule-button workspace-surface-control"
              :aria-label="'移除执行时间 ' + (index + 2)"
              :disabled="busy"
              @click="form.dates.splice(index, 1)"
            >
              移除
            </button>
          </view>
          <view class="schedule-actions">
            <button
              class="schedule-button workspace-surface-control"
              :disabled="busy || form.dates.length >= taskScheduleDateLimit - 1"
              @click="addDate"
            >
              再加一个时间
            </button>
          </view>
        </view>
        <label ref="taskInput"
          >交给小 R 的任务<textarea
            v-model="form.text"
            class="workspace-surface-control schedule-input schedule-text"
            :maxlength="12000"
            :disabled="busy"
            :placeholder="taskPlaceholder"
          />
        </label>
        <template v-if="list?.attachmentScope">
          <!-- #ifdef H5 -->
          <text v-if="readingPaste" class="schedule-note" role="status"
            >正在读取附件…</text
          >
          <!-- #endif -->
          <AttachmentStrip
            :files="formFiles"
            :removable="!busy"
            @remove="removeFile"
            @preview="previewFile"
          />
          <text
            v-if="drafts.error.value && !error"
            class="schedule-error"
            role="alert"
            >{{ drafts.error.value }}</text
          >
        </template>
        <view class="schedule-actions schedule-footer">
          <button
            class="schedule-button workspace-surface-control"
            :disabled="busy"
            @click="close"
          >
            取消
          </button>
          <button
            class="schedule-button workspace-surface-control schedule-primary"
            :disabled="busy || !connected || readingPaste"
            @click="save"
          >
            保存任务
          </button>
        </view>
      </view>

      <template v-else-if="connected">
        <view class="schedule-actions">
          <button
            class="schedule-button workspace-surface-control schedule-primary"
            :disabled="!list || busy"
            @click="edit()"
          >
            新建任务
          </button>
          <button
            v-if="error"
            class="schedule-button workspace-surface-control"
            :disabled="busy"
            @click="refresh"
          >
            刷新
          </button>
        </view>
        <text v-if="connected && available && !list && !error" role="status"
          >正在读取任务…</text
        >
        <text v-else-if="list && !list.tasks.length" class="schedule-note"
          >暂无定时任务</text
        >
        <view
          v-for="task in list?.tasks"
          :key="task.id"
          class="schedule-card workspace-surface-control"
        >
          <text class="schedule-name">{{ task.name }}</text>
          <text class="schedule-note"
            >{{ repeats[task.repeat] }} ·
            {{
              task.nextAt
                ? '下次 ' + formatTime(task.nextAt)
                : task.enabled && usesChinaCalendar(task.repeat)
                  ? '等待节假日安排更新'
                  : '已停止排程'
            }}</text
          >
          <text v-if="task.runs[0]" class="schedule-note"
            >最近一次 · {{ states[task.runs[0].state] }}</text
          >
          <text
            v-if="needsLogin(task) || task.runBlocked"
            class="schedule-note"
            >{{
              needsLogin(task)
                ? '请先登录或配置任务使用的模型接入'
                : task.runBlocked
            }}</text
          >
          <view class="schedule-actions schedule-card-actions">
            <button
              class="schedule-button workspace-surface-control"
              :disabled="busy"
              @click="edit(task)"
            >
              编辑
            </button>
            <button
              class="schedule-button workspace-surface-control"
              :disabled="busy"
              @click="submit(task.enabled ? 'pause' : 'resume', task)"
            >
              {{ task.enabled ? '暂停' : '启用' }}
            </button>
            <button
              class="schedule-button workspace-surface-control"
              :disabled="
                busy ||
                needsLogin(task) ||
                ['starting', 'queued', 'running'].includes(task.runs[0]?.state)
              "
              @click="submit('run', task)"
            >
              立即执行
            </button>
            <button
              class="schedule-button workspace-surface-control"
              :aria-expanded="expanded === task.id"
              @click="expanded = expanded === task.id ? '' : task.id"
            >
              执行记录
            </button>
            <button
              class="schedule-button workspace-surface-control"
              :disabled="busy"
              @click="confirmDelete(task)"
            >
              删除
            </button>
          </view>
          <view v-if="expanded === task.id" class="schedule-history">
            <text v-if="!task.runs.length" class="schedule-note"
              >暂无执行记录</text
            >
            <view
              v-for="run in task.runs"
              :key="run.id"
              class="schedule-history-row"
            >
              <text>{{ formatTime(run.at) }} · {{ states[run.state] }}</text>
              <text v-if="run.error" class="schedule-error">{{
                run.error
              }}</text>
              <button
                v-if="run.threadId"
                class="schedule-button workspace-surface-control"
                @click="emit('openRun', run.threadId)"
              >
                查看会话
              </button>
            </view>
          </view>
        </view>
      </template>
    </view>
  </AppFormDialog>
  <AppFormDialog
    :visible="open && Boolean(deleting)"
    title="删除定时任务"
    :busy="busy"
    :class="effectClasses"
    class="schedule-delete-dialog"
    style="--app-form-dialog-width: 360px"
    @close="close"
  >
    <text class="schedule-delete-text">
      删除「{{ deleting?.name }}」及其执行记录？已创建的会话仍可在小 R
      工作目录查看。
    </text>
    <text v-if="error" class="schedule-error" role="alert">{{ error }}</text>
    <template #footer>
      <view class="schedule-delete-actions">
        <button class="text-button" :disabled="busy" @click="close">
          取消
        </button>
        <button
          class="text-button schedule-confirm-delete"
          :disabled="busy || !connected || !deleting"
          @click="
            deleting &&
            submit('remove', { id: deleting.id, revision: deleting.revision })
          "
        >
          确认删除
        </button>
      </view>
    </template>
  </AppFormDialog>
  <AttachmentPreview
    v-if="preview"
    :source="preview.source"
    :name="preview.name"
    @close="preview = undefined"
  />
</template>

<style scoped>
.schedule-panel,
.schedule-form,
.schedule-card,
.schedule-history,
.schedule-history-row,
.schedule-datetime,
label {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.schedule-panel,
.schedule-form {
  gap: 16px;
}
.schedule-card {
  padding: 14px;
  border-radius: 14px;
}
.schedule-name {
  font-weight: 600;
}
.schedule-note {
  color: var(--text-secondary);
  font-size: 13px;
}
.schedule-error {
  color: var(--error-color, #e77e7e);
}
.schedule-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.schedule-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  margin: 0;
  padding: 6px 12px;
  border: 1px solid var(--neutral-38);
  border-radius: 10px;
  background-color: #303030;
  color: #fff !important;
  font-size: 13px;
  line-height: 1.4;
}
.schedule-button:disabled {
  opacity: 0.55;
}
.schedule-repeat .schedule-button,
.schedule-custom .schedule-button {
  min-height: 32px;
  padding: 3px 9px;
  font-size: 12px;
}
.schedule-custom .schedule-custom-date .schedule-button {
  min-height: 34px;
}
.schedule-primary {
  background-color: #525252;
}
.schedule-button.workspace-selection-surface {
  background-color: var(
    --liquid-glass-fill,
    var(--workspace-selection-background)
  );
  outline: 1px solid var(--control-accent);
  outline-offset: -1px;
}
.schedule-card-actions {
  gap: 6px;
}
.schedule-footer {
  justify-content: flex-end;
}
.schedule-delete-dialog.app-form-dialog-backdrop {
  z-index: 121;
}
.schedule-delete-text {
  display: block;
  overflow-wrap: anywhere;
}
.schedule-delete-dialog .schedule-error {
  display: block;
  margin-block-start: 8px;
}
.schedule-delete-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 12px;
}
.schedule-delete-actions button {
  padding: 8px 16px;
  border-radius: var(--radius-pill);
  font-size: 14px;
}
.schedule-delete-actions .schedule-confirm-delete {
  color: var(--text-error);
  background: var(--surface-model);
}
.schedule-custom-date {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px;
}
.schedule-custom-date > :first-child {
  min-width: 0;
}
.schedule-card-actions .schedule-button {
  min-height: 30px;
  padding: 3px 8px;
  font-size: 12px;
}
.schedule-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid var(--neutral-38);
  border-radius: 8px;
}
.schedule-text {
  min-height: 110px;
}
.schedule-history {
  border-top: 1px solid var(--neutral-38);
  padding-top: 10px;
}
.schedule-history-row {
  align-items: flex-start;
}
@media (max-width: 360px) {
  .schedule-datetime :deep(.app-datetime-picker) {
    flex-direction: column;
  }
}
</style>
