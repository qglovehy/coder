<script setup lang="ts">
import { reactive } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import OmniSideDrawer from './OmniSideDrawer.vue'
import { featurePromptGroups, isManagementFeature } from './featurePrompts'

defineProps<{
  open: boolean
  disabled: boolean
  managementAvailable?: boolean
}>()
const emit = defineEmits<{ close: []; select: [prompt: string, id: string] }>()
const collapsed = reactive(new Set<string>())

/** 展开或收起一组内置功能。
 * @param group 功能分组名称。
 */
function toggle(group: string) {
  if (!collapsed.delete(group)) {
    collapsed.add(group)
  }
}
</script>

<template>
  <OmniSideDrawer
    id="omni-features-panel"
    :open="open"
    label="功能清单"
    icon="menu"
    @close="emit('close')"
  >
    <view class="omni-floating-list omni-history-list">
      <text
        v-if="disabled"
        class="omni-menu-note omni-feature-note"
        role="status"
      >
        当前输入框不可编辑
      </text>
      <view
        v-for="group in featurePromptGroups"
        :key="group.name"
        class="omni-history-group"
      >
        <button
          class="omni-menu-row omni-history-project"
          hover-class="none"
          role="button"
          tabindex="0"
          data-omni-keyboard
          :aria-expanded="!collapsed.has(group.name)"
          @click="toggle(group.name)"
        >
          <text class="ellipsis">{{ group.name }}</text>
          <AppIcon name="chevron" :size="12" />
        </button>
        <view v-if="!collapsed.has(group.name)" class="omni-history-threads">
          <button
            v-for="feature in group.items"
            :key="feature.id"
            class="omni-menu-row omni-feature-row"
            hover-class="none"
            role="button"
            data-omni-keyboard
            :tabindex="
              disabled ||
              (isManagementFeature(feature.id) && !managementAvailable)
                ? -1
                : 0
            "
            :aria-disabled="
              disabled ||
              (isManagementFeature(feature.id) && !managementAvailable)
            "
            :disabled="
              disabled ||
              (isManagementFeature(feature.id) && !managementAvailable)
            "
            :aria-label="feature.title"
            @click="emit('select', feature.prompt, feature.id)"
          >
            <text>{{ feature.title }}</text>
            <text class="omni-menu-note">{{ feature.purpose }}</text>
          </button>
        </view>
      </view>
    </view>
  </OmniSideDrawer>
</template>
