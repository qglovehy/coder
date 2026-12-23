<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { skillSources as sources } from '@/services/skillManagement'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import AppPagination from '@/components/AppPagination.vue'
import type { useSkillManagement } from '@/composables/useSkillManagement'

const props = defineProps<{
  management: ReturnType<typeof useSkillManagement>
}>()
const skills = props.management
const pageSize = 15
const page = ref(1)
const listScroll = ref<InstanceType<typeof AppScrollView> | null>(null)
const pageCount = computed(() =>
  Math.max(1, Math.ceil(skills.filtered.value.length / pageSize)),
)
const visibleSkills = computed(() =>
  skills.filtered.value.slice(
    (page.value - 1) * pageSize,
    page.value * pageSize,
  ),
)

watch(
  [skills.available, skills.connection],
  ([available]) => {
    page.value = 1

    if (available) {
      void skills.refresh()
    }
  },
  { immediate: true },
)

watch(skills.query, () => {
  page.value = 1

  void listScroll.value?.scrollTo(0)
})

watch(pageCount, (count) => {
  page.value = Math.min(page.value, count)
})

watch(page, () => {
  void listScroll.value?.scrollTo(0)
})
</script>

<template>
  <section class="skill-settings" aria-label="技能">
    <view class="skill-heading">
      <text class="skill-heading-title">技能</text>
      <button
        class="primary-button skill-add"
        hover-class="none"
        :disabled="!skills.available()"
        @click="skills.create()"
      >
        <AppIcon name="plus" :size="18" svg />
        <text>新增技能</text>
      </button>
    </view>

    <view class="skill-toolbar">
      <AppInput
        v-model="skills.query.value"
        label="搜索技能"
        placeholder="搜索技能"
        :disabled="!skills.available()"
      />
      <button
        class="icon-button skill-refresh"
        hover-class="none"
        aria-label="刷新技能"
        data-tooltip="刷新"
        :disabled="!skills.available() || skills.loading.value"
        @click="skills.refresh()"
      >
        <AppIcon name="refresh" :size="17" />
      </button>
    </view>

    <text v-if="skills.listError.value" class="skill-error" role="alert">{{
      skills.listError.value
    }}</text>
    <text v-if="skills.warning.value" class="skill-status" role="status">{{
      skills.warning.value
    }}</text>
    <text v-if="!skills.available()" class="skill-status"
      >连接电脑后管理技能</text
    >
    <text
      v-else-if="skills.loading.value && !skills.skills.value.length"
      class="skill-status"
      role="status"
      >正在读取技能…</text
    >
    <text
      v-else-if="!skills.filtered.value.length && !skills.listError.value"
      class="skill-status"
    >
      {{ skills.query.value.trim() ? '没有匹配的技能' : '暂无技能' }}
    </text>

    <AppScrollView
      v-if="skills.filtered.value.length"
      ref="listScroll"
      scroll-y
      class="skill-list"
    >
      <view v-for="skill in visibleSkills" :key="skill.id" class="skill-row">
        <AppIcon class="skill-file" name="file" :size="17" />
        <view class="skill-info">
          <button
            class="text-button skill-name"
            hover-class="none"
            :aria-label="skill.name"
            @click="skills.open(skill, 'preview')"
          >
            {{ skill.name }}
          </button>
          <text v-if="skill.description" class="skill-description">{{
            skill.description
          }}</text>
        </view>
        <text class="skill-source">{{ sources[skill.source] }}</text>
        <view
          class="skill-actions"
          :class="{ 'skill-actions-empty': !skill.editable }"
        >
          <template v-if="skill.editable">
            <button
              class="icon-button skill-action"
              hover-class="none"
              :aria-label="'编辑 ' + skill.name"
              data-tooltip="编辑"
              @click="skills.open(skill, 'edit')"
            >
              <AppIcon name="edit" :size="16" svg />
            </button>
            <button
              class="icon-button skill-action skill-delete"
              hover-class="none"
              :aria-label="'删除 ' + skill.name"
              data-tooltip="删除"
              :disabled="skills.deleting.value"
              @click="skills.remove(skill)"
            >
              <AppIcon name="trash" :size="16" svg />
            </button>
          </template>
        </view>
      </view>
    </AppScrollView>

    <AppPagination
      :page="page"
      :page-count="pageCount"
      @change="page = $event"
    />
  </section>
</template>

<style scoped lang="scss">
.skill-settings {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  min-width: 0;
}
.skill-heading,
.skill-toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.skill-heading {
  justify-content: space-between;
}
.skill-heading-title {
  color: var(--neutral-dd);
  font-size: 15px;
  font-weight: 650;
}
.skill-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
  font-size: 12px;
  white-space: nowrap;
}
.skill-toolbar :deep(.app-input) {
  flex: 1;
  min-height: 36px;
  --app-input-radius: var(--radius-9);
}
.skill-refresh {
  flex: 0 0 36px;
  height: 36px;
}
.skill-list {
  flex: 1;
  height: 0;
  min-width: 0;
  border-block: 1px solid var(--neutral-38);
}
.skill-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto 66px;
  align-items: center;
  gap: 10px;
  min-height: 58px;
  padding: 5px 4px;
}
.skill-row + .skill-row {
  border-top: 1px solid var(--neutral-38);
}
.skill-row:is(:hover, :focus-within) {
  background: var(--hover-08);
}
.skill-file {
  opacity: 0.68;
}
.skill-info {
  display: grid;
  justify-items: start;
  gap: 4px;
  min-width: 0;
}
.skill-name {
  justify-self: start;
  max-width: 100%;
  min-height: 0;
  padding: 0;
  color: var(--neutral-dd);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  text-align: start;
  white-space: normal;
  overflow-wrap: anywhere;
}
.skill-name:is(:hover, :focus-visible) {
  color: var(--text-link);
  text-decoration: underline;
}
.skill-description,
.skill-source,
.skill-status {
  color: var(--neutral-aa);
  font-size: 12px;
}
.skill-description {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.skill-source {
  white-space: nowrap;
}
.skill-actions {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
  opacity: 0;
}
.skill-row:is(:hover, :focus-within) .skill-actions {
  opacity: 1;
}
.skill-action {
  flex: 0 0 32px;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
}
.skill-delete {
  color: var(--error);
  opacity: 0.54;
}
.skill-delete :deep(.app-icon) {
  filter: brightness(0) saturate(100%) invert(47%) sepia(44%) saturate(2285%)
    hue-rotate(325deg) brightness(102%) contrast(93%);
}
.skill-delete:is(:hover, :focus-visible) {
  opacity: 0.8;
  background: var(--danger-action-background);
}
.skill-error {
  color: var(--error);
  font-size: 12px;
}
@media (hover: none) {
  .skill-actions {
    opacity: 1;
  }
  .skill-action {
    flex-basis: 38px;
    width: 38px;
    height: 38px;
  }
}
@media (max-width: 560px) {
  .skill-row {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 4px 6px;
    padding: 8px 0;
  }
  .skill-file {
    display: none;
  }
  .skill-source {
    grid-column: 1;
    grid-row: 2;
  }
  .skill-actions {
    grid-column: 2;
    grid-row: span 2;
  }
  .skill-actions-empty {
    display: none;
  }
}
</style>
