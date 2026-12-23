<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import type { RemoteSkill } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  visible: boolean
  skills: RemoteSkill[]
  loading: boolean
  error: string
  activeIndex: number
}>()
const emit = defineEmits<{ select: [skill: RemoteSkill]; retry: [] }>()
</script>

<template>
  <MotionPresence
    :visible="visible"
    class="skill-menu"
    role="listbox"
    aria-label="可用技能"
  >
    <view class="skill-heading">
      <text>命令与技能</text>

      <text class="skill-count">{{ skills.length }}</text>
    </view>

    <text v-if="loading" class="skill-note">正在读取电脑上的技能…</text>

    <button
      v-if="error"
      hover-class="none"
      class="skill-note error-text"
      @click="emit('retry')"
    >
      {{ error }} · 点击重试
    </button>

    <text v-if="!loading && !error && !skills.length" class="skill-note"
      >没有匹配的技能</text
    >

    <AppScrollView
      class="skill-options"
      :style="{ height: skills.length * 44 + 'px' }"
      scroll-y
      :scroll-into-view="'skill-option-' + activeIndex"
      :scroll-with-animation="false"
    >
      <button
        v-for="(skill, index) in skills"
        :id="'skill-option-' + index"
        :key="skill.path || skill.name"
        hover-class="none"
        class="skill-option"
        :class="{ active: index === activeIndex }"
        role="option"
        tabindex="-1"
        :aria-selected="index === activeIndex"
        :title="
          skill.name + (skill.description ? '\n' + skill.description : '')
        "
        :disabled="!skill.enabled"
        @click="emit('select', skill)"
      >
        <AppIcon
          :name="skill.command ? 'terminal' : skill.path ? 'folder' : 'refresh'"
          :size="16"
        />

        <text class="skill-name">{{ skill.displayName }}</text>

        <text v-if="!skill.enabled" class="skill-status">{{
          skill.path ? '已禁用' : '当前不可用'
        }}</text>

        <text class="skill-id">{{ skill.name }}</text>
      </button>
    </AppScrollView>
  </MotionPresence>
</template>

<style scoped lang="scss">
.skill-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  right: 0;
  z-index: 12;
  max-height: min(400px, 48vh);
  box-sizing: border-box;
  padding: 6px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-12);
  background: var(--neutral-34);
  box-shadow: 0 4px 16px var(--overlay-0008);
  display: flex;
  flex-direction: column;
}
.skill-heading,
.skill-note {
  flex-shrink: 0;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--neutral-bb);
}
.skill-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.skill-count {
  color: var(--neutral-88);
  font-size: 12px;
}
.skill-options {
  max-height: min(308px, 38vh);
  min-height: 0;
}
.skill-option {
  box-sizing: border-box;
  flex-shrink: 0;
  width: 100%;
  height: 44px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  border-radius: var(--radius-6);
  text-align: left;
}
.skill-option.active {
  background: var(--hover-12);
}
.skill-name {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-ee);
}
.skill-status {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--neutral-88);
}
.skill-id {
  min-width: 0;
  max-width: 50%;
  font-size: 12px;
  font-weight: 400;
  color: var(--neutral-88);
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.skill-option:disabled .skill-name {
  color: var(--neutral-88);
}
</style>
