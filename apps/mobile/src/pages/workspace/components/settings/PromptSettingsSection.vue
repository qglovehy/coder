<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import SoulAgentOptions from './SoulAgentOptions.vue'
import { showDialog } from '@/services/dialog'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '@/services/defaultInstructions'
import { agentInstructionsLimit } from '@coder/protocol/settings'
import {
  fullStackPromptId,
  promptCategoryDescriptionLimit,
  promptCategoryNameLimit,
  promptNameKey,
  type PromptCategories,
} from '@/services/promptCategories'

const props = defineProps<{
  modelValue: PromptCategories
  visible: boolean
  connected?: boolean
  saving?: boolean
  defaultId?: string
}>()
const emit = defineEmits<{
  'update:modelValue': [value: PromptCategories]
  setDefault: [id: string]
}>()
const selectedId = ref('')
const editingName = ref<'new' | 'rename' | null>(null)
const name = ref('')
const nameError = ref('')
const newInstructions = ref('')
const newDescription = ref('')
const creating = computed(() => editingName.value === 'new')
const savedDefaultId = computed(
  () => props.defaultId ?? props.modelValue.activeId,
)
const selected = computed(
  () =>
    props.modelValue.categories.find(({ id }) => id === selectedId.value) ??
    props.modelValue.categories.find(
      ({ id }) => id === props.modelValue.activeId,
    )!,
)

watch(
  () => props.visible,
  () => {
    selectedId.value = ''

    editingName.value = null
  },
)

/** 切换当前编辑的分类，默认分类由独立按钮设置。
 * @param id 用户选择的分类。
 */
function select(id: string) {
  selectedId.value = id

  editingName.value = null
}

/** 打开新增或重命名字段。
 * @param mode 当前分类操作。
 */
function startNameEditor(mode: 'new' | 'rename') {
  name.value = mode === 'rename' ? selected.value.name : ''

  nameError.value = ''

  newInstructions.value = ''

  newDescription.value = ''

  editingName.value = mode
}

/** 在分类草稿中创建或重命名，已保存设置等显式提交后更新。 */
function applyName() {
  if (!editingName.value || props.saving) {
    return false
  }

  const title = name.value.trim()
  const current = props.modelValue
  const renaming = editingName.value === 'rename'
  const existing = renaming ? selected.value.id : ''

  if (!title || title.length > promptCategoryNameLimit) {
    nameError.value = '智能体名称需为 1–40 个字符'

    return false
  }

  if (
    current.categories.some(
      (category) =>
        category.id !== existing &&
        promptNameKey(category.name) === promptNameKey(title),
    )
  ) {
    nameError.value = '智能体名称已存在'

    return false
  }

  if (renaming) {
    emit('update:modelValue', {
      ...current,
      categories: current.categories.map((category) =>
        category.id === existing ? { ...category, name: title } : category,
      ),
    })
  } else {
    const id =
      'prompt-' +
      (globalThis.crypto?.randomUUID?.() ??
        Date.now().toString(36) + '-' + Math.random().toString(36).slice(2))

    emit('update:modelValue', {
      ...current,
      categories: [
        ...current.categories,
        {
          id,
          name: title,
          instructions: newInstructions.value,
          description: newDescription.value,
        },
      ],
    })

    selectedId.value = id
  }

  editingName.value = null

  return true
}

defineExpose({ applyNewPrompt: () => !creating.value || applyName() })

/** 更新正在编辑的分类正文。
 * @param instructions 当前输入或恢复的提示词。
 */
function setInstructions(instructions: string) {
  emit('update:modelValue', {
    ...props.modelValue,
    categories: props.modelValue.categories.map((category) =>
      category.id === selected.value.id
        ? {
            ...category,
            instructions: instructions.slice(0, agentInstructionsLimit),
          }
        : category,
    ),
  })
}

/** 同时支持 uni-app 和 H5 的 textarea 事件。
 * @param event 正文输入事件。
 */
function inputInstructions(event: Event) {
  const detail = (event as CustomEvent<{ value: string }>).detail

  const instructions =
    detail?.value ?? (event.target as HTMLTextAreaElement)?.value ?? ''

  if (creating.value) {
    newInstructions.value = instructions.slice(0, agentInstructionsLimit)

    return
  }

  setInstructions(instructions)
}

/** 保存当前草稿中的可选描述。
 * @param event 描述输入事件。
 */
function inputDescription(event: Event) {
  const value =
    (event as CustomEvent<{ value: string }>).detail?.value ??
    (event.target as HTMLTextAreaElement)?.value ??
    ''
  const description = value.slice(0, promptCategoryDescriptionLimit)

  if (creating.value) {
    newDescription.value = description

    return
  }

  emit('update:modelValue', {
    ...props.modelValue,
    categories: props.modelValue.categories.map((category) =>
      category.id === selected.value.id
        ? { ...category, description }
        : category,
    ),
  })
}

/** 删除草稿分类，删除当前默认时回到内置分类。 */
async function removeCategory() {
  const { id, name } = selected.value
  const original = props.modelValue
  const { confirm } = await showDialog({
    title: '删除智能体',
    content: '删除「' + name + '」及其提示词？电脑上的 Soul 记录将保留。',
    confirmText: '删除',
  })

  if (
    !confirm ||
    !props.visible ||
    props.saving ||
    original !== props.modelValue
  ) {
    return
  }

  emit('update:modelValue', {
    activeId: original.activeId === id ? fullStackPromptId : original.activeId,
    categories: original.categories.filter((category) => category.id !== id),
  })

  select('')
}
</script>

<template>
  <view class="prompt-settings-section">
    <view class="prompt-category-pane" aria-label="智能体列表">
      <view class="prompt-settings-heading">
        <text>智能体</text>

        <button
          hover-class="none"
          class="prompt-icon"
          aria-label="新增智能体"
          data-tooltip="新增智能体"
          :disabled="creating || saving"
          @click="startNameEditor('new')"
        >
          <AppIcon name="plus" :size="16" />
        </button>
      </view>

      <AppScrollView scroll-y class="prompt-category-scroll">
        <button
          v-for="category in modelValue.categories"
          :key="category.id"
          hover-class="none"
          class="prompt-category-item text-button"
          :aria-pressed="!creating && selected.id === category.id"
          :title="category.name"
          @click="select(category.id)"
        >
          <text class="prompt-category-label">{{ category.name }}</text>

          <text v-if="category.autoCreated" class="prompt-category-default"
            >自动创建</text
          >
          <text
            v-else-if="category.id === savedDefaultId"
            class="prompt-category-default"
            >默认</text
          >
        </button>
      </AppScrollView>
    </view>

    <AppScrollView scroll-y class="prompt-editor-scroll">
      <view class="prompt-editor">
        <view v-if="creating" class="prompt-settings-heading">
          <text>添加智能体</text>
        </view>

        <view v-if="editingName" class="prompt-name-editor">
          <view class="prompt-name-row">
            <AppInput
              v-model="name"
              class="prompt-category-name"
              label="智能体名称"
              placeholder="智能体名称"
              @update:model-value="nameError = ''"
              @confirm="applyName"
            />

            <view class="prompt-actions">
              <button
                hover-class="none"
                class="prompt-action"
                @click="applyName"
              >
                {{ creating ? '添加' : '确定' }}
              </button>

              <button
                hover-class="none"
                class="prompt-action"
                @click="editingName = null"
              >
                取消
              </button>
            </view>
          </view>

          <text v-if="nameError" class="prompt-error" role="alert">{{
            nameError
          }}</text>
        </view>

        <SoulAgentOptions
          v-if="!creating"
          :agent-id="selected.id"
          :available="Boolean(visible && connected)"
        >
          <template #heading="{ settings, sync }">
            <view class="prompt-settings-heading">
              <text>智能体提示词</text>

              <view class="prompt-actions">
                <button
                  v-if="!selected.autoCreated && selected.id !== savedDefaultId"
                  hover-class="none"
                  class="prompt-action prompt-default"
                  :disabled="saving"
                  @click="emit('setDefault', selected.id)"
                >
                  设为默认
                </button>

                <button
                  v-if="selected.id === fullStackPromptId"
                  hover-class="none"
                  class="prompt-action prompt-reset"
                  @click="setInstructions(DEFAULT_CUSTOM_INSTRUCTIONS)"
                >
                  恢复默认
                </button>

                <template v-else>
                  <button
                    hover-class="none"
                    class="prompt-icon"
                    aria-label="重命名智能体"
                    data-tooltip="重命名智能体"
                    @click="startNameEditor('rename')"
                  >
                    <AppIcon name="edit" :size="15" />
                  </button>

                  <button
                    hover-class="none"
                    class="prompt-icon"
                    aria-label="删除智能体"
                    data-tooltip="删除智能体"
                    :disabled="saving"
                    @click="removeCategory"
                  >
                    <AppIcon name="trash" :size="15" />
                  </button>
                </template>

                <button
                  hover-class="none"
                  class="prompt-action memory-toggle"
                  :class="{ 'memory-toggle-off': settings?.enabled === false }"
                  aria-label="当前智能体记忆"
                  :aria-pressed="settings?.enabled === true"
                  :disabled="
                    !visible ||
                    !connected ||
                    typeof settings?.enabled !== 'boolean'
                  "
                  @click="sync({ enabled: !settings?.enabled })"
                >
                  {{
                    typeof settings?.enabled !== 'boolean'
                      ? '记忆开关'
                      : settings.enabled
                        ? '记忆开启'
                        : '记忆关闭'
                  }}
                </button>
              </view>
            </view>
          </template>
        </SoulAgentOptions>

        <textarea
          :key="creating ? 'new' : selected.id"
          class="instructions-input"
          :value="creating ? newInstructions : selected.instructions"
          :maxlength="agentInstructionsLimit"
          :adjust-position="false"
          placeholder="输入智能体提示词"
          aria-label="智能体提示词"
          @input="inputInstructions"
        />

        <text class="prompt-settings-note"
          >{{ (creating ? newInstructions : selected.instructions).length }} /
          {{ agentInstructionsLimit }}</text
        >
        <text>智能体描述</text>
        <textarea
          :key="creating ? 'new-description' : selected.id + '-description'"
          class="instructions-input description-input"
          :value="creating ? newDescription : (selected.description ?? '')"
          :maxlength="promptCategoryDescriptionLimit"
          :adjust-position="false"
          placeholder="简单说明它适合做什么，供小 R 分派任务时参考（选填）"
          aria-label="智能体描述"
          @input="inputDescription"
        />
      </view>
    </AppScrollView>
  </view>
</template>

<style scoped lang="scss">
.prompt-settings-section {
  display: grid;
  grid-template-columns: minmax(86px, 29%) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 12px;
  min-height: 0;
}
.prompt-category-pane,
.prompt-editor,
.prompt-name-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.prompt-editor {
  padding-inline-end: var(--settings-content-inset, 0px);
  padding-block-end: 14px;
}
.prompt-settings-heading,
.prompt-name-row,
.prompt-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.prompt-actions {
  min-width: 0;
  flex-wrap: wrap;
}
.prompt-settings-heading {
  justify-content: space-between;
  min-height: 32px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--neutral-dd);
}
.prompt-category-pane {
  border-right: 1px solid var(--neutral-38);
  padding-right: 7px;
}
.prompt-category-scroll {
  flex: 1;
  height: 0;
  min-height: 0;
}
.prompt-editor-scroll {
  height: 100%;
  min-height: 0;
  min-width: 0;
  overscroll-behavior-y: contain;
}
.prompt-category-item.text-button {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
  padding: 5px 7px;
  border-left: 2px solid transparent;
  border-radius: var(--radius-9);
  text-align: left;
  font-size: 13px;
}
.prompt-category-item[aria-pressed='true'] {
  border-left-color: var(--control-accent);
  background: var(--hover-08);
}
.prompt-category-label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prompt-category-default {
  color: var(--control-accent);
  font-size: 11px;
}
.prompt-name-row {
  justify-content: flex-end;
  flex-wrap: wrap;
}
.prompt-category-name {
  flex: 1 1 130px;
  min-width: 65px;
}
.prompt-action,
.prompt-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 32px;
  padding: 0 9px;
  font-size: 12px;
  white-space: nowrap;
}
.prompt-action {
  background: var(--hover-06);
  color: var(--neutral-ee);
}
.prompt-reset,
.memory-toggle {
  width: 74px;
}
.memory-toggle {
  background: color-mix(in srgb, var(--control-accent) 10%, transparent);
  color: var(--control-accent);
}
.memory-toggle[aria-pressed='true'] {
  background: color-mix(in srgb, var(--control-accent) 22%, transparent);
}
.memory-toggle-off {
  background: var(--danger-action-background);
  color: var(--toast-error-text);
}
.prompt-default {
  color: var(--control-accent);
}
.prompt-icon {
  width: 32px;
  padding: 0;
}
.instructions-input {
  flex: none;
  width: 100%;
  height: clamp(112px, calc(var(--viewport-height, 100vh) - 285px), 380px);
  box-sizing: border-box;
  padding: 12px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-9);
  background: var(--surface-dialog);
  color: var(--neutral-ee);
  font-size: 13px;
  line-height: 1.6;
  resize: vertical;
}
.instructions-input,
.instructions-input :deep(textarea) {
  overscroll-behavior-y: contain;
}
.description-input {
  height: 84px;
}
.prompt-settings-note,
.prompt-error {
  font-size: 12px;
  line-height: 1.6;
}
.prompt-settings-note {
  color: var(--neutral-88);
}
.prompt-error {
  color: var(--toast-error-text);
}
</style>
