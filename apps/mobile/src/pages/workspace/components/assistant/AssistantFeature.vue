<script setup lang="ts">
import { settingFields } from '../../../../../../../packages/feature-catalog/src/settings'
import { skillSources } from '@/services/skillManagement'
import {
  computed,
  ref,
  shallowRef,
  watch,
  type ComponentPublicInstance,
} from 'vue'
import {
  assistantWorkspaceLabel,
  type AssistantTaskEdit,
  type AssistantTurn,
} from '@coder/protocol/assistant'
import type { RemotePermissionMode } from '@coder/protocol/remote'
import { knowledgeCaptureLocation } from '@coder/protocol/personalKnowledge'
import TaskModelPicker from '@/components/TaskModelPicker.vue'
import AppInput from '@/components/AppInput.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import AppSelect from '@/components/AppSelect.vue'
import KnowledgeArticleAttachments from '../knowledge/KnowledgeArticleAttachments.vue'
import KnowledgeNoteEditor from '../knowledge/KnowledgeNoteEditor.vue'
import {
  isAssistantWorkProject,
  projectTaskFields,
  projectRegistration,
  projectRename,
  workspaceFeatures,
} from '../../../../../../../packages/feature-catalog/src/workspace'
import type { AssistantWorkspaceControl } from './useAssistantWorkspace'
const props = defineProps<{
  turn: AssistantTurn
  control: AssistantWorkspaceControl
  assistantName: string
  busy: boolean
  connected?: boolean
  tools?: boolean
}>()
const emit = defineEmits<{ openTool: [id: string] }>()
const feature = computed(() => props.turn.feature)
const renamingProject = computed(
  () => feature.value?.call.id === projectRename.id,
)
const projectOptions = computed(
  () => feature.value?.projectsToRename ?? feature.value?.directories,
)
const namingProject = computed(
  () =>
    renamingProject.value || feature.value?.call.id === projectRegistration.id,
)
const info = computed(() =>
  [projectRegistration, projectRename, ...workspaceFeatures].find(
    (item) => item.id === feature.value?.call.id,
  ),
)
const directoryChoice = ref<number>()
const directoryIndex = computed(
  () =>
    directoryChoice.value ??
    (projectOptions.value?.length === 1 ? 0 : undefined),
)
const projectNameDraft = ref<string>()

watch(
  () => props.turn.id,
  () => {
    directoryChoice.value = undefined

    projectNameDraft.value = undefined
  },
)

const projectName = computed(
  () =>
    projectNameDraft.value ??
    (renamingProject.value
      ? ''
      : (projectOptions.value?.[directoryIndex.value ?? -1]?.name
          .trim()
          .slice(0, 100) ?? '')),
)
const directoryDisabled = computed(
  () =>
    !props.control.current(props.turn) ||
    props.busy ||
    !!props.control.running.value,
)

/** 选中要导入的目录或要改名的项目。
 * @param index 点选的位置。
 */
function chooseDirectory(index: number) {
  if (directoryIndex.value !== index) {
    directoryChoice.value = index

    projectNameDraft.value = undefined
  }
}

/** 从聊天卡片提交已选目标和项目名称。 */
function confirmDirectory() {
  if (
    directoryDisabled.value ||
    directoryIndex.value === undefined ||
    !projectName.value.trim()
  ) {
    return
  }

  void props.control.saveProjectName(
    props.turn,
    directoryIndex.value,
    projectName.value.trim(),
  )
}

const labels: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(settingFields).map(([key, field]) => [
      key,
      field.description,
    ]),
  ),
  enabled: '启用',
  group: '设置分组',
  text: '消息',
  compact: '发送前压缩',
  knowledge: '知识库',
  permissionMode: '访问权限',
  confirm: '执行前确认',
  target: '范围',
  project: '项目',
  goal: '目标',
  agent: '智能体',
  agentReason: '选择理由',
  newName: '新名称',
  append: '追加',
  query: '查找',
  skill: '技能',
  source: '来源',
  description: '说明',
  body: '正文',
  task: '任务',
  toolDraft: '制作并测试工具',
  instructions: '提示词',
  acceptance: '验收',
  useTool: '试用后读取本次结果',
  thread: '会话',
  name: '名称',
  path: '位置',
  section: '分类',
  destination: '归档位置',
  captureResult: '整理后归档',
  title: '标题',
  markdown: '正文',
  operation: '操作',
  configuration: '连接配置',
  at: '首次执行时间',
  repeat: '重复频率',
}
const working = computed(() => props.control.running.value === props.turn.id)
const showRunning = computed(
  () =>
    working.value ||
    (feature.value?.status === 'running' &&
      block.value !== 'toolAuthorization'),
)
const steps = computed(
  () => feature.value?.sequence ?? (feature.value ? [feature.value.call] : []),
)
const taskFields = ['goal', 'agent', 'task', 'acceptance'] as const
type TaskField = (typeof taskFields)[number]
const taskParameters = projectTaskFields
const taskEdits = ref<Partial<Record<number, AssistantTaskEdit>>>({})
const editing = computed(
  () =>
    props.control.modelEnabled.value &&
    feature.value?.status === 'pending' &&
    props.control.current(props.turn),
)
const captureEditor = shallowRef<InstanceType<typeof KnowledgeNoteEditor>>()
const captureEditing = computed(
  () =>
    feature.value?.call.id === 'knowledge.capture' &&
    feature.value.status === 'pending' &&
    props.control.captureEditingEnabled.value &&
    props.control.current(props.turn),
)
const captureEmpty = computed(
  () => captureEditing.value && captureEditor.value?.markdown.trim() === '',
)
const captureAttachments = computed(() => {
  const args = feature.value?.call.args

  if (args?.saveAttachments !== true) {
    return []
  }
  const names =
    typeof args.attachmentNames === 'string'
      ? args.attachmentNames.replaceAll('\r\n', '\n').split('\n').filter(Boolean)
      : undefined

  return (props.turn.attachments ?? []).filter(
    ({ name }) => !names || names.includes(name),
  )
})
const captureDisabled = computed(
  () =>
    captureEditing.value &&
    (!captureEditor.value ||
      captureEmpty.value ||
      captureEditor.value.tooLong ||
      captureEditor.value.picking),
)

/** Keep the active editor available for validation and confirmation.
 * @param editor Editor instance or null when the card leaves the page.
 */
function setCaptureEditor(editor: Element | ComponentPublicInstance | null) {
  captureEditor.value =
    (editor as InstanceType<typeof KnowledgeNoteEditor> | null) ?? undefined
}
const agentOptions = computed(() =>
  Array.from(
    new Set([
      ...props.control.agents.value.map(({ name }) => name),
      ...steps.value
        .filter(({ id }) => id === 'agent.create')
        .map(({ args }) => String(args.name)),
      ...steps.value
        .filter(({ id }) => id === 'project.task')
        .map(({ args }) => String(args.agent)),
    ]),
    (name) => ({ value: name, label: name }),
  ),
)
const editedTasks = computed(() =>
  Object.values(taskEdits.value).filter((edit): edit is AssistantTaskEdit =>
    Boolean(edit),
  ),
)

/** 更新卡片中的一项分工，保留同行的其他修改。
 * @param index 分工在确认卡中的位置。
 * @param field 要修改的字段。
 * @param value 用户输入的文本。
 */
function editTask(index: number, field: TaskField, value: string) {
  const args = steps.value[index].args

  taskEdits.value[index] = {
    index,
    goal: String(args.goal),
    agent: String(args.agent),
    task: String(args.task),
    acceptance: String(args.acceptance),
    ...taskEdits.value[index],
    [field]: value,
  }
}

/** 获取用户修改后的值，未编辑时显示原提议。
 * @param index 分工在确认卡中的位置。
 * @param field 要显示的字段。
 */
function taskValue(index: number, field: TaskField) {
  return (
    taskEdits.value[index]?.[field] ?? String(steps.value[index].args[field])
  )
}

const validEdits = computed(() =>
  editedTasks.value.every((edit) =>
    taskFields.every(
      (field) =>
        edit[field].trim() &&
        edit[field].trim().length <= taskParameters[field].maxLength,
    ),
  ),
)
const modelChoice = ref<{ id: string; effort: string }>()
const suggested = computed(() => props.control.suggestedModel(props.turn))
const model = computed(
  () =>
    modelChoice.value ?? {
      id: suggested.value?.id ?? '',
      effort: suggested.value?.defaultEffort ?? '',
    },
)
const choosingModel = computed(
  () =>
    props.control.modelEnabled.value &&
    (info.value?.id === 'project.task' ||
      info.value?.id === 'thread.send' ||
      info.value?.id === 'model.switch'),
)
const permissionOptions = [
  { value: 'full', label: '完全访问' },
  { value: 'ask', label: '操作前询问' },
] as const
const permissionChoice = ref<RemotePermissionMode>()
const taskPermission = computed(() => permissionChoice.value ?? 'full')
const changingTaskPermission = computed(
  () =>
    editing.value &&
    props.control.taskPermissionsEnabled.value &&
    info.value?.id === 'project.task',
)
const confirmedTaskPermission = computed(
  () =>
    permissionOptions.find(
      ({ value }) => value === feature.value?.task?.permissionMode,
    )?.label,
)

/** 保存确认卡上选中的权限。
 * @param value 下拉框选项的值。
 */
function selectTaskPermission(value: string) {
  if (value === 'full' || value === 'ask') {
    permissionChoice.value = value
  }
}
const unresolvedModel = computed(
  () =>
    !modelChoice.value &&
    Boolean(feature.value?.call.args.model) &&
    !suggested.value,
)
const canConfirm = computed(
  () =>
    !choosingModel.value ||
    (!unresolvedModel.value &&
      (info.value?.id !== 'model.switch' || props.control.hasThread.value) &&
      (!model.value.id ||
        props.control.modelOptions.value.some(
          ({ id }) => id === model.value.id,
        ))),
)
const confirmDisabled = computed(
  () =>
    !props.control.current(props.turn) ||
    props.busy ||
    !!props.control.running.value ||
    !canConfirm.value ||
    !validEdits.value ||
    captureDisabled.value,
)

/** Confirm the pending proposal with any changes made in its card. */
function confirmFeature() {
  if (confirmDisabled.value) {
    return
  }

  void props.control.decide(
    props.turn,
    true,
    choosingModel.value ? model.value : undefined,
    editedTasks.value,
    false,
    false,
    changingTaskPermission.value ? taskPermission.value : undefined,
    captureEditing.value ? captureEditor.value?.draft() : undefined,
  )
}
const execution = computed(
  () => feature.value?.task?.execution ?? feature.value?.execution,
)
const block = computed(() => feature.value?.task?.block)
const blockHint = {
  quota: '当前模型额度不足或已限流。选择新模型后，可以在原会话继续这一步。',
  approval: '需要你审批操作。打开项目会话查看并处理。',
  input: '智能体有问题需要你回答。打开项目会话继续。',
  auth: '模型接入需要重新登录或检查 API 配置。处理后可以继续任务。',
  toolAuthorization: '账号授权通过后，小R会继续读取本次结果。',
  network: '模型连接中断。恢复连接后可以继续任务。',
  context:
    '会话内容超出模型可处理的范围。可先在项目会话压缩上下文，或换一个模型。',
  stopped: '这一步已停止。可以先查看项目会话，再决定是否继续。',
  failed: '这一步没有完成。请查看原因和项目会话，再决定是否继续。',
} as const
const resumable = computed(
  () =>
    props.control.modelEnabled.value &&
    feature.value?.status === 'failed' &&
    Boolean(feature.value.task?.checkpoint && feature.value.task.threadId),
)
const recoveryModel = ref<{ id: string; effort: string }>({
  id: '',
  effort: '',
})
const recoveryOption = computed(() =>
  props.control.modelOptions.value.find(
    ({ id }) => id === recoveryModel.value.id,
  ),
)
const quotaCanResume = computed(() =>
  Boolean(
    recoveryOption.value &&
    (recoveryOption.value.model !== execution.value?.model ||
      recoveryOption.value.provider !== execution.value?.provider),
  ),
)
const executionName = computed(
  () =>
    props.control.modelOptions.value.find(
      ({ provider, model }) =>
        provider === execution.value?.provider &&
        model === execution.value?.model,
    )?.label ?? execution.value?.model,
)

/** 为所选模型使用该模型的默认思考强度。
 * @param id 所选模型的标识，空值表示跟随默认。
 */
function selectModel(id: string) {
  modelChoice.value = {
    id,
    effort:
      props.control.modelOptions.value.find((item) => item.id === id)
        ?.defaultEffort ?? '',
  }
}
const location = computed(() => {
  const { path, name } = steps.value[0]?.args ?? {}

  if (!path) {
    return '在连接电脑的用户目录下新建「' + name + '」'
  }

  if (new RegExp('^[a-z]:[\\\\/]?$', 'i').test(String(path))) {
    return '在指定盘下新建「' + name + '」'
  }

  return '使用指定目录，末级文件夹不存在时创建'
})
</script>
<template>
  <view
    v-if="feature && info && !(namingProject && feature.status === 'cancelled')"
    class="feature workspace-surface workspace-card"
    :class="{ 'project-task-card': info.id === 'project.task' }"
  >
    <view class="workspace-surface-layer" aria-hidden="true" />
    <text class="heading">{{
      steps[0]?.id === 'project.add' && info.id === 'project.task'
        ? '新建项目并执行任务'
        : info.title
    }}</text>
    <text v-if="feature.status === 'pending' && !namingProject" class="hint">{{
      steps[0]?.id === 'project.add' && info.id === 'project.task'
        ? location + '，然后在新会话中开始下列任务。'
        : info.id === 'project.add'
          ? location
          : info.id === 'note.add'
            ? '保存到知识库，同名分类会自动复用。'
            : info.id === 'settings.update'
              ? '确认后将保存以下全局设置。'
              : info.id === 'project.task'
                ? '确认后派发到所选项目会话。'
                : info.id === 'project.remove'
                  ? '核对项目名称和目录后确认移除。'
                  : info.scenario
    }}</text>
    <view v-for="(step, index) in namingProject ? [] : steps" :key="index">
      <text
        v-if="feature.sequence && feature.sequence.length > 1"
        class="heading"
        >{{ index + 1 }} ·
        {{ workspaceFeatures.find((item) => item.id === step.id)?.title }}</text
      >
      <template v-for="(value, key) in step.args" :key="key">
        <view
          v-if="
            key !== 'model' &&
            key !== 'replyInChat' &&
            key !== 'showTaskCard' &&
            key !== 'saveAttachments' &&
            key !== 'attachmentNames' &&
            !(key === 'agentReason' && taskEdits[index]) &&
            !(key === 'confirm' && value === false)
          "
          class="field"
          :class="{
            'capture-body-field':
              step.id === 'knowledge.capture' && key === 'markdown',
            'editor-field':
              editing &&
              step.id === 'project.task' &&
              (key === 'task' || key === 'acceptance'),
          }"
        >
          <text class="hint">{{
            key === 'section' && step.id === 'knowledge.capture'
              ? '笔记分组'
              : labels[key]
          }}</text>
          <text v-if="key === 'project' && isAssistantWorkProject(value)">{{
            assistantWorkspaceLabel(assistantName)
          }}</text>
          <text v-else-if="key === 'knowledge'" selectable>{{
            value ? '开启' : '关闭'
          }}</text>
          <text v-else-if="key === 'captureResult'">{{
            value ? '整理后生成归档确认' : '仅返回整理结果'
          }}</text>
          <text v-else-if="key === 'permissionMode'">{{
            permissionOptions.find((item) => item.value === value)?.label
          }}</text>
          <template v-else-if="editing && step.id === 'project.task'">
            <AppInput
              v-if="key === 'goal'"
              label="目标"
              placeholder="输入任务目标"
              :model-value="taskValue(index, 'goal')"
              :maxlength="taskParameters.goal.maxLength"
              :disabled="busy || !!control.running.value"
              @update:model-value="editTask(index, 'goal', $event)"
            />
            <AppSelect
              v-else-if="key === 'agent'"
              label="智能体"
              inline
              floating
              positioning="fixed"
              :model-value="taskValue(index, 'agent')"
              :options="agentOptions"
              :disabled="busy || !!control.running.value"
              @update:model-value="editTask(index, 'agent', $event)"
            />
            <AppRichTextEditor
              v-else-if="key === 'task' || key === 'acceptance'"
              class="task-editor"
              :initial-markdown="taskValue(index, key)"
              :label="labels[key]"
              :placeholder="'输入' + labels[key]"
              :maxlength="taskParameters[key].maxLength"
              :disabled="busy || !!control.running.value"
              @change="editTask(index, key, $event)"
            />
            <text v-else selectable>{{ value }}</text>
          </template>
          <KnowledgeNoteEditor
            v-else-if="step.id === 'knowledge.capture' && key === 'markdown'"
            :key="turn.id + ':' + feature.status"
            :ref="setCaptureEditor"
            :initial-text="String(value)"
            :images="feature.knowledgeEntry?.images ?? []"
            :note-id="
              String(step.args.destination).startsWith('source:')
                ? undefined
                : feature.knowledgeEntry?.id
            "
            :source-id="
              String(step.args.destination).startsWith('source:')
                ? feature.knowledgeEntry?.id
                : undefined
            "
            :readonly="!captureEditing"
            :disabled="busy || !!control.running.value"
          >
            <template v-if="captureAttachments.length" #attachments>
              <KnowledgeArticleAttachments
                v-if="feature.status === 'completed' && feature.knowledgeEntry"
                :id="feature.knowledgeEntry.id"
                :kind="
                  String(step.args.destination).startsWith('source:')
                    ? 'source'
                    : 'document'
                "
                :connected="!!connected"
              />
              <view v-else class="capture-originals">
                <text class="hint">随条目保存的原件</text>
                <text selectable>{{
                  captureAttachments.map(({ name }) => name).join('、')
                }}</text>
              </view>
            </template>
          </KnowledgeNoteEditor>
          <text v-else selectable>{{
            key === 'source'
              ? skillSources[String(value)]
              : key === 'destination'
                ? knowledgeCaptureLocation(String(value))
                : typeof value === 'boolean'
                  ? value
                    ? '是'
                    : '否'
                  : value
          }}</text>
          <text
            v-if="
              step.id === 'knowledge.capture' &&
              key === 'markdown' &&
              captureEmpty
            "
            class="hint"
            role="alert"
            >请填写正文或添加图片</text
          >
        </view>
      </template>
    </view>
    <template
      v-if="
        choosingModel && feature.status === 'pending' && control.current(turn)
      "
    >
      <view class="field model-field">
        <text class="hint">会话模型</text>
        <TaskModelPicker
          label="会话模型"
          default-label="跟随默认"
          :models="control.modelOptions.value"
          :model="model.id"
          :effort="model.effort"
          :loading="control.modelsLoading?.value"
          :disabled="busy || !!control.running.value"
          @model="selectModel"
          @effort="modelChoice = { id: model.id, effort: $event }"
          @refresh="control.refreshModels?.()"
        />
      </view>
      <view v-if="changingTaskPermission" class="field model-field">
        <text class="hint">访问权限</text>
        <AppSelect
          label="访问权限"
          inline
          floating
          positioning="fixed"
          :model-value="taskPermission"
          :options="permissionOptions"
          :disabled="busy || !!control.running.value"
          @update:model-value="selectTaskPermission"
        />
      </view>
      <text v-if="control.mayCharge(model.id)" class="hint"
        >此接入可能计费或不支持逐次审批，确认前请核对权限和费用。</text
      >
      <text v-if="unresolvedModel" class="hint"
        >请在列表中选择「{{
          feature.call.args.model
        }}」对应的模型，或选择跟随默认。</text
      >
      <text
        v-if="info.id === 'model.switch' && !control.hasThread.value"
        class="hint"
        >请先打开要设置的会话，再向小R发起请求。</text
      >
    </template>
    <view v-else-if="executionName" class="field">
      <text class="hint">会话模型</text><text>{{ executionName }}</text>
    </view>
    <view v-if="confirmedTaskPermission" class="field">
      <text class="hint">访问权限</text
      ><text>{{ confirmedTaskPermission }}</text>
    </view>
    <text v-if="feature.information" class="hint"
      >确认后调用
      {{
        feature.information.readTool?.tool ||
        feature.information.runTool?.pluginId
      }}
      并解析结果。</text
    >
    <text v-if="feature.detail && !feature.task" class="detail" selectable>{{
      feature.detail
    }}</text>
    <text v-if="block" class="hint" role="status">{{ blockHint[block] }}</text>
    <view
      v-if="
        control.modelEnabled.value &&
        (block === 'quota' || (resumable && block === 'context'))
      "
      class="field model-field"
    >
      <text class="hint">更换模型</text>
      <TaskModelPicker
        label="更换执行模型"
        :models="control.modelOptions.value"
        :model="recoveryModel.id"
        :effort="recoveryModel.effort"
        :loading="control.modelsLoading?.value"
        :disabled="busy || !!control.running.value"
        @model="
          recoveryModel = {
            id: $event,
            effort:
              control.modelOptions.value.find(({ id }) => id === $event)
                ?.defaultEffort ?? '',
          }
        "
        @effort="recoveryModel = { ...recoveryModel, effort: $event }"
        @refresh="control.refreshModels?.()"
      />
    </view>
    <text
      v-if="
        resumable && recoveryModel.id && control.mayCharge(recoveryModel.id)
      "
      class="hint"
      >继续执行可能产生模型费用。</text
    >
    <text v-if="block === 'quota' && !resumable" class="hint"
      >原轮次还在运行。可以先打开项目会话停止它，再用新模型继续。</text
    >
    <view
      v-if="feature.task?.threadId || showRunning"
      class="actions task-footer"
    >
      <view v-if="showRunning" class="feature-running" role="status">
        <view class="loading-orbit loading-orbit--inline" aria-hidden="true" />
        <text>
          {{ feature.status === 'running' ? '运行中' : '处理中' }}
          {{
            control.progress.value === undefined
              ? ''
              : control.progress.value + '%'
          }}
        </text>
      </view>
      <button
        v-if="feature.task?.threadId && tools && feature.task.tool"
        :disabled="busy"
        @click="emit('openTool', feature.task.tool.pluginId)"
      >
        {{
          feature.task.tool.needsAuthorization
            ? '授权「' + feature.task.tool.name + '」'
            : '打开「' + feature.task.tool.name + '」'
        }}
      </button>
      <button
        v-if="feature.task?.threadId && resumable"
        :disabled="
          busy ||
          !!control.running.value ||
          (block === 'quota' && !quotaCanResume)
        "
        @click="control.resumeTask(turn, recoveryModel)"
      >
        {{ block === 'quota' ? '换模型并继续' : '继续这一步' }}
      </button>
      <button
        v-if="feature.task?.threadId"
        class="task-open-conversation"
        :disabled="busy || !!control.running.value"
        @click="control.openTask(turn)"
      >
        查看项目会话
      </button>
    </view>
    <template v-if="!showRunning && feature.status === 'pending'">
      <view
        v-if="projectOptions && control.owned(turn)"
        class="directory-options"
      >
        <button
          v-for="(directory, index) in projectOptions"
          :key="directory.path"
          class="directory-option"
          :class="
            directoryIndex === index &&
            'workspace-surface-control workspace-selection-surface'
          "
          :aria-pressed="directoryIndex === index"
          :disabled="directoryDisabled"
          @click="chooseDirectory(index)"
        >
          <text class="heading">{{ directory.name }}</text>
          <text class="hint">{{ directory.path }}</text>
        </button>
      </view>
      <view
        v-if="
          projectOptions && control.owned(turn) && directoryIndex !== undefined
        "
        class="directory-name"
      >
        <text class="hint">{{
          renamingProject ? '新项目名称' : '项目名称'
        }}</text>
        <AppInput
          :model-value="projectName"
          :label="renamingProject ? '新项目名称' : '项目名称'"
          :placeholder="renamingProject ? '输入新项目名称' : '输入项目名称'"
          :maxlength="100"
          :disabled="directoryDisabled"
          @update:model-value="projectNameDraft = $event"
          @confirm="confirmDirectory"
        />
      </view>
      <view
        v-if="control.owned(turn)"
        class="actions confirm-actions"
      >
        <button
          :disabled="busy || !!control.running.value"
          @click="control.decide(turn, false)"
        >
          取消
        </button>
        <button
          v-if="namingProject && directoryIndex !== undefined"
          class="feature-confirm"
          :disabled="directoryDisabled || !projectName.trim()"
          @click="confirmDirectory"
        >
          {{ renamingProject ? '确认改名' : '加入项目列表' }}
        </button>
        <button
          v-else-if="!namingProject"
          class="feature-confirm"
          :disabled="confirmDisabled"
          :aria-disabled="confirmDisabled"
          @click="confirmFeature"
        >
          {{
            info.id === 'knowledge.import'
              ? '选择备份 ZIP'
              : info.id === 'project.remove'
                ? '核对项目'
                : '确认' + info.title
          }}
        </button>
      </view>
      <text v-if="!control.current(turn)" class="hint">{{
        control.owned(turn)
          ? '请先打开原来的聊天，再回来确认。'
          : '请在发起操作的工作区确认，或重新发送请求。'
      }}</text>
    </template>
    <text v-if="editing && !validEdits" class="hint" role="alert"
      >请填写目标、任务和验收，并检查字数。</text
    >
  </view>
</template>
<style scoped>
.feature {
  --feature-padding-inline: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface-raised);
  padding: 14px var(--feature-padding-inline);
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-12);
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.55;
}
.project-task-card {
  border: 0;
}
.project-task-card > .workspace-surface-layer::after {
  content: none;
}
.heading {
  font-weight: 600;
}
.feature-running {
  display: flex;
  align-items: center;
  gap: 7px;
}
.detail {
  white-space: pre-wrap;
}
.field {
  padding-block: 3px;
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  column-gap: 8px;
  white-space: pre-wrap;
}
.hint {
  opacity: 0.76;
  font-size: 13px;
}
.capture-originals {
  display: grid;
  gap: 4px;
  overflow-wrap: anywhere;
}
.model-field {
  grid-template-columns: 64px minmax(0, 1fr);
  align-items: center;
}
.task-editor {
  --rich-text-body-min-height: 7.5em;
  --rich-text-body-max-height: clamp(10rem, 35vh, 16rem);
  background: var(--surface-input);
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-12);
}
.task-editor:focus-within {
  border-color: var(--focus-ring);
}
.task-editor :deep(.rich-text-toolbar) {
  gap: 2px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--neutral-29);
}
.task-editor :deep(.tiptap),
.task-editor :deep(.rich-text-fallback) {
  box-sizing: border-box;
  padding: 10px 12px;
}
.capture-body-field {
  --rich-text-body-max-height: clamp(10rem, 36vh, 28rem);
  grid-template-columns: minmax(0, 1fr);
  row-gap: 4px;
  margin-inline: calc(-1 * var(--feature-padding-inline));
}
.capture-body-field > .hint {
  padding-inline: var(--feature-padding-inline);
}
.capture-body-field :deep(.rich-text-toolbar) {
  padding-inline: var(--feature-padding-inline);
  border-bottom: 1px solid var(--neutral-29);
}
.capture-body-field :deep(.tiptap) {
  box-sizing: border-box;
  padding: 8px var(--feature-padding-inline);
}
@media (max-width: 640px) {
  .editor-field {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 4px;
  }
  .task-editor {
    --rich-text-body-min-height: 6.5em;
  }
}
.actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.confirm-actions {
  justify-content: flex-end;
}
.task-footer {
  align-items: center;
}
.task-footer .task-open-conversation {
  margin-inline-start: auto;
  color: var(--control-accent);
  border-color: currentColor;
}
.directory-options {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.directory-option {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  width: 100%;
  margin: 0;
  padding: 8px 12px;
  border: 0;
  border-radius: var(--radius-8);
  color: inherit;
  text-align: left;
  font-size: 14px;
  line-height: 1.4;
  white-space: normal;
  overflow-wrap: anywhere;
}
.directory-name {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  --app-input-radius: var(--radius-8);
}
.actions button {
  margin: 0;
  padding: 6px 14px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-pill);
  font-size: 14px;
  line-height: 1.6;
  color: inherit;
}
.confirm-actions button {
  border: 0;
}
.confirm-actions .feature-confirm {
  color: var(--control-accent);
}
.task-footer button:first-of-type {
  color: var(--control-accent);
  border-color: currentColor;
}
</style>
