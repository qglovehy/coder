<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppCheckboxMark from '@/components/AppCheckboxMark.vue'
import AppIcon from '@/components/AppIcon.vue'
import { transport } from '@/services/transport'
import type {
  ConversationKnowledgeModule,
  ConversationKnowledgeScope,
} from '@coder/protocol/personalKnowledge'

const props = defineProps<{
  visible: boolean
  initialScope: ConversationKnowledgeScope
  save: (scope: ConversationKnowledgeScope) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const modules = ref<ConversationKnowledgeModule[]>([])
const scope = ref<ConversationKnowledgeScope>([])
const loading = ref(false)
const loaded = ref(false)
const saving = ref(false)
const error = ref('')
const expanded = ref(new Set<string>())
let revision = 0
const groups = [
  { id: 'sources', title: '资料库' },
  { id: 'notes', title: '笔记与复盘' },
  { id: 'profile', title: '个人画像' },
]
const children = computed(() => {
  const result = new Map<string, ConversationKnowledgeModule[]>()

  for (const item of modules.value) {
    if (item.parentId) {
      const items = result.get(item.parentId) || []

      items.push(item)

      result.set(item.parentId, items)
    }
  }

  return result
})
const selected = computed(() => {
  const ids =
    scope.value === 'all' ? modules.value.map(({ id }) => id) : scope.value

  return new Set(
    ids.flatMap((id) => children.value.get(id)?.map((item) => item.id) ?? [id]),
  )
})
const sections = computed(() =>
  groups.flatMap((group) => {
    const rows = modules.value
      .filter((item) => item.group === group.id && !item.parentId)
      .flatMap((item) => {
        const items = children.value.get(item.id) ?? []
        const parent = {
          ...item,
          depth: 1,
          ids: items.length ? items.map(({ id }) => id) : [item.id],
          expandable: Boolean(items.length),
        }

        return expanded.value.has(item.id)
          ? [
              parent,
              ...items.map((child) => ({
                ...child,
                depth: 2,
                ids: [child.id],
                expandable: false,
              })),
            ]
          : [parent]
      })

    return rows.length
      ? [
          {
            ...group,
            rows,
            ids: rows
              .filter(({ depth }) => depth === 1)
              .flatMap(({ ids }) => ids),
          },
        ]
      : []
  }),
)

/** Load current module names and remove unavailable choices from the draft.
 * @param active Revision of the dialog requesting the list.
 */
async function load(active: number) {
  loading.value = true

  error.value = ''

  try {
    const result = await transport.request<ConversationKnowledgeModule[]>(
      'knowledge.conversationModules',
    )

    if (active === revision) {
      modules.value = result

      scope.value =
        props.initialScope === 'all'
          ? 'all'
          : result
              .filter(({ id }) => props.initialScope.includes(id))
              .map(({ id }) => id)

      expanded.value = new Set(
        result.flatMap(({ id, parentId }) =>
          parentId && scope.value !== 'all' && scope.value.includes(id)
            ? [parentId]
            : [],
        ),
      )

      loaded.value = true
    }
  } catch (cause) {
    if (active === revision) {
      error.value =
        cause instanceof Error ? cause.message : '无法读取知识库模块'
    }
  } finally {
    if (active === revision) {
      loading.value = false
    }
  }
}

watch(
  () => props.visible,
  (visible) => {
    const active = ++revision

    if (visible) {
      loaded.value = false

      saving.value = false

      void load(active)
    }
  },
  { immediate: true },
)

/** 判断某组可选模块的全选、半选或未选状态。
 * @param ids 组内实际可选的叶子模块。
 */
function checked(ids: string[]): boolean | 'mixed' {
  const count = ids.filter((id) => selected.value.has(id)).length

  return count === ids.length ? true : count > 0 ? 'mixed' : false
}

/** 切换单项或整组，同时保留其他分组的选择。
 * @param ids 要切换的实际模块。
 */
function toggle(ids: string[]) {
  if (saving.value) {
    return
  }
  const next = new Set(selected.value)
  const enabled = checked(ids) !== true

  for (const id of ids) {
    if (enabled) {
      next.add(id)
    } else {
      next.delete(id)
    }
  }

  scope.value = [...next]
}

/** 展开或收起小模块列表，不改变勾选。
 * @param id 大模块标识。
 */
function toggleExpanded(id: string) {
  if (!expanded.value.delete(id)) {
    expanded.value.add(id)
  }
}

/** Save the draft for the current conversation. */
async function submit() {
  if (saving.value || !loaded.value) {
    return
  }
  const active = revision

  saving.value = true

  error.value = ''

  try {
    let next = scope.value

    if (next !== 'all') {
      next = [
        ...new Set(
          next.map((id) => {
            const parent = modules.value.find(
              (item) => item.id === id,
            )?.parentId
            const items = parent && children.value.get(parent)

            return parent &&
              items &&
              items.every((item) => selected.value.has(item.id))
              ? parent
              : id
          }),
        ),
      ]
    }

    await props.save(next)

    if (active === revision) {
      emit('close')
    }
  } catch (cause) {
    if (active === revision) {
      error.value =
        cause instanceof Error ? cause.message : '保存知识库范围失败'
    }
  } finally {
    if (active === revision) {
      saving.value = false
    }
  }
}
</script>

<template>
  <AppFormDialog
    :visible="visible"
    title="会话知识库"
    :busy="saving"
    style="
      --app-form-dialog-width: 680px;
      --app-form-dialog-height: min(720px, 88dvh);
      --app-form-dialog-body-flex: 1 1 auto;
    "
    @close="emit('close')"
  >
    <view class="scope-content">
      <text v-if="loading" role="status">正在读取知识库模块…</text>
      <text v-if="error" class="scope-error" role="alert">{{ error }}</text>
      <button
        v-if="!loaded && !loading"
        class="text-button scope-action"
        hover-class="none"
        @click="load(revision)"
      >
        重新读取
      </button>

      <template v-if="loaded">
        <view class="scope-toolbar">
          <text aria-live="polite">{{
            scope === 'all'
              ? '全部知识库'
              : selected.size
                ? '已选 ' + selected.size + ' 项'
                : '本会话不查阅知识库'
          }}</text>
          <view class="scope-actions">
            <button
              class="text-button scope-action"
              hover-class="none"
              :disabled="saving || scope === 'all'"
              @click="scope = 'all'"
            >
              全选
            </button>
            <button
              class="text-button scope-action"
              hover-class="none"
              :disabled="saving || !selected.size"
              @click="scope = []"
            >
              清空
            </button>
          </view>
        </view>

        <view
          v-for="group in sections"
          :key="group.id"
          role="group"
          :aria-label="group.title"
        >
          <button
            class="scope-row scope-heading text-button"
            role="checkbox"
            hover-class="none"
            :disabled="saving"
            :tabindex="saving ? -1 : 0"
            :aria-checked="checked(group.ids)"
            @click="toggle(group.ids)"
            @keydown.space.prevent="toggle(group.ids)"
            @keydown.enter.prevent="toggle(group.ids)"
          >
            <text>{{ group.title }}</text>
            <AppCheckboxMark :checked="checked(group.ids)" />
          </button>
          <view
            v-for="item in group.rows"
            :key="item.id"
            class="scope-item"
            :class="{ 'scope-child': item.depth === 2 }"
          >
            <button
              v-if="item.expandable"
              class="scope-expand text-button"
              role="button"
              hover-class="none"
              data-tooltip=""
              :tabindex="saving ? -1 : 0"
              :disabled="saving"
              :aria-label="
                (expanded.has(item.id) ? '收起' : '展开') + item.title
              "
              :aria-expanded="expanded.has(item.id)"
              @click="toggleExpanded(item.id)"
              @keydown.enter.prevent="toggleExpanded(item.id)"
              @keydown.space.prevent="toggleExpanded(item.id)"
            >
              <AppIcon name="chevron" :size="14" />
            </button>
            <button
              role="checkbox"
              hover-class="none"
              class="scope-row text-button"
              :aria-checked="checked(item.ids)"
              :tabindex="saving ? -1 : 0"
              :disabled="saving"
              @click="toggle(item.ids)"
              @keydown.space.prevent="toggle(item.ids)"
              @keydown.enter.prevent="toggle(item.ids)"
            >
              <text>{{ item.title }}</text>
              <AppCheckboxMark :checked="checked(item.ids)" />
            </button>
          </view>
        </view>
      </template>
    </view>
    <template v-if="loaded" #footer>
      <view class="scope-actions scope-footer">
        <button
          class="text-button scope-action"
          hover-class="none"
          :disabled="saving"
          @click="emit('close')"
        >
          取消
        </button>
        <button class="primary-button" :disabled="saving" @click="submit">
          {{ saving ? '保存中…' : '保存范围' }}
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.scope-content {
  display: grid;
  gap: 14px;
  padding: 2px 0;
}
.scope-toolbar,
.scope-actions,
.scope-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.scope-toolbar,
.scope-row {
  justify-content: space-between;
}
.scope-toolbar {
  flex-wrap: wrap;
}
.scope-heading {
  font-weight: 650;
}
.scope-item {
  display: flex;
  align-items: center;
  margin-inline-start: 32px;
}
.scope-item.scope-child {
  margin-inline-start: 80px;
}
.scope-expand {
  flex: 0 0 28px;
  min-height: 32px;
}
.scope-expand[aria-expanded='true'] {
  transform: rotate(90deg);
}
.scope-row {
  width: 100%;
  min-height: 44px;
  padding: 6px 9px;
  text-align: left;
  overflow-wrap: anywhere;
}
.scope-content :is(.scope-row, .scope-expand, .scope-action) {
  background: transparent;
}
.scope-action {
  min-height: 36px;
  padding: 0 6px;
}
.scope-footer {
  justify-content: flex-end;
}
.scope-error {
  color: var(--text-error);
}
</style>
