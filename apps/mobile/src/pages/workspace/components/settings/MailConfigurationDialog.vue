<script setup lang="ts">
import { computed, ref } from 'vue'
import AppInput from '@/components/AppInput.vue'
import { useMailConfiguration } from '@/composables/useMailConfiguration'
import ConfigurationDialog from './ConfigurationDialog.vue'

const props = defineProps<{ visible: boolean; connected: boolean }>()
const emit = defineEmits<{
  close: []
  saved: [temperatureReminderEnabled: boolean]
}>()
const dialog = ref<InstanceType<typeof ConfigurationDialog> | null>(null)
const mail = useMailConfiguration({
  visible: () => props.visible,
  connected: () => props.connected,
  saved: (status) => emit('saved', status.temperatureReminderEnabled),
})
const disabled = computed(
  () =>
    !props.connected ||
    !mail.state.value ||
    mail.loading.value ||
    mail.saving.value,
)
const fields = [
  {
    key: 'host',
    label: 'SMTP 服务器',
    placeholder: 'smtp.qq.com',
  },
  { key: 'port', label: 'SMTP 端口', placeholder: '465 或 587' },
  { key: 'user', label: '发信邮箱', placeholder: 'name@example.com' },
  { key: 'from', label: '发件人地址（可选）', placeholder: '留空使用发信邮箱' },
  {
    key: 'recipient',
    label: '电脑提醒收信邮箱',
    placeholder: '勾选电脑提醒时必填',
  },
] as const
const reminders = [
  {
    key: 'batteryReminderEnabled',
    label: '电源电量提醒',
  },
  {
    key: 'temperatureReminderEnabled',
    label: '电脑温度提醒',
  },
] as const

/** 切换指定提醒；读取、保存或断线期间保留原选择。
 * @param key 当前提醒开关对应的表单字段。
 */
function toggleReminder(key: (typeof reminders)[number]['key']) {
  if (!disabled.value) {
    mail.draft.value[key] = !mail.draft.value[key]
  }
}

/** 让页面的原生返回键复用弹窗关闭保护。 */
function close() {
  dialog.value?.close()
}

defineExpose({ close })
</script>

<template>
  <ConfigurationDialog
    ref="dialog"
    :visible="visible"
    title="配置邮箱"
    :saving="mail.saving.value"
    :loading="mail.loading.value"
    :save-disabled="disabled"
    :read-disabled="!connected"
    save-label="保存邮箱配置"
    @close="emit('close')"
    @read="mail.read"
    @save="mail.save"
  >
    <view class="mail-fields">
      <view
        v-for="field in fields"
        :key="field.key"
        class="configuration-field mail-field"
        :class="{
          'mail-field-host': field.key === 'host',
          'mail-field-port': field.key === 'port',
        }"
      >
        <text class="configuration-label">{{ field.label }}</text>

        <AppInput
          v-model="mail.draft.value[field.key]"
          :label="field.label"
          :placeholder="field.placeholder"
          :disabled="disabled"
        />
      </view>

      <view class="configuration-field mail-field">
        <text class="configuration-label">SMTP 授权码</text>

        <AppInput
          v-model="mail.draft.value.password"
          label="SMTP 授权码"
          :placeholder="
            mail.state.value?.passwordConfigured
              ? '已配置，留空保留'
              : '邮箱 SMTP 授权码'
          "
          password
          :disabled="disabled"
        />
      </view>
    </view>

    <view class="configuration-field">
      <text class="configuration-label">提醒</text>

      <view class="mail-reminders" role="group" aria-label="提醒">
        <button
          v-for="reminder in reminders"
          :key="reminder.key"
          hover-class="none"
          class="mail-reminder"
          role="checkbox"
          :aria-label="reminder.label"
          :aria-checked="mail.draft.value[reminder.key]"
          :aria-disabled="disabled"
          :disabled="disabled"
          @click="toggleReminder(reminder.key)"
        >
          <view
            class="mail-checkbox"
            :class="{ checked: mail.draft.value[reminder.key] }"
            aria-hidden="true"
          >
            <view
              v-if="mail.draft.value[reminder.key]"
              class="mail-checkbox-mark"
            />
          </view>

          <text class="configuration-label">{{ reminder.label }}</text>
        </button>
      </view>
    </view>

    <text class="configuration-note">授权码仅存电脑；保存后生效。</text>

    <text v-if="!connected" class="error-text" role="alert"
      >请先连接电脑。</text
    >

    <text v-if="mail.error.value" class="error-text" role="alert">{{
      mail.error.value
    }}</text>
  </ConfigurationDialog>
</template>

<style scoped lang="scss">
.mail-fields {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 12px;
}
.mail-field {
  flex: 0 0 100%;
}
.mail-field-host {
  flex: 1 1 0;
}
.mail-field-port {
  flex: 0 0 88px;
}
.mail-reminders {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mail-reminder {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  text-align: left;
}
.mail-reminder:where(:not([disabled])):is(:hover, :active) {
  background-color: var(--workspace-option-hover, var(--theme-option-hover));
}
.mail-reminder[aria-checked='true'] {
  --button-disabled-background: var(
    --workspace-option-selected,
    var(--theme-option-selected)
  );
  background-color: var(--button-disabled-background);
}
.mail-reminder[disabled] {
  opacity: 0.5;
}
.mail-checkbox {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border: 1px solid var(--neutral-88);
  border-radius: var(--radius-5);
}
.mail-checkbox.checked {
  background: var(--control-accent);
  border-color: var(--control-accent);
  color: var(--control-accent-foreground);
}
.mail-checkbox-mark {
  width: 5px;
  height: 9px;
  margin-top: -2px;
  border-right: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
}
</style>
