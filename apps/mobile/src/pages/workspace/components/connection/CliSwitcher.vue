<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import {
  cliAccountLabel,
  cliConnectionIcon,
  cliLabel,
  type CliProvider,
} from '@/services/cliProfiles'
import type { RemoteCliAuthentication } from '@/types/protocol'
import {
  isApiProvider,
  type ApiConnection,
} from '@coder/protocol/apiConnections'

const props = defineProps<{
  provider: CliProvider
  providers: CliProvider[]
  disabled: boolean
  connections?: ApiConnection[]
  canConfigure?: boolean
  busyProviders?: CliProvider[]
  logoutProviders?: CliProvider[]
  loggingOut?: CliProvider | null
  compact?: boolean
  dormant?: boolean
  embedded?: boolean
  authentication?: Partial<
    Record<CliProvider, RemoteCliAuthentication['state']>
  >
}>()
const emit = defineEmits<{
  select: [provider: CliProvider]
  configure: []
  configureLocal: []
  refreshActivity: []
  login: [provider: CliProvider]
  logout: [provider: CliProvider]
}>()
const visible = defineModel<boolean>('open', { default: false })
const brandScrolling = ref(false)
const brandShift = ref(0)
const brandStyle = computed(() => ({
  '--brand-shift': -brandShift.value + 'px',
}))
const visibleProviders = computed(() =>
  [
    ...new Set([
      ...props.providers,
      ...(props.connections || []).map((value) => value.id),
    ]),
  ].filter(
    (provider) =>
      provider === 'codex' ||
      provider === 'codex2' ||
      provider === 'codex3' ||
      provider === 'deepseek' ||
      provider === 'grok' ||
      provider === 'claude' ||
      provider === 'gemini' ||
      isApiProvider(provider),
  ),
)
const providerGroups = computed(() =>
  [
    {
      label: '内置登录',
      providers: visibleProviders.value.filter(
        (value) => !isApiProvider(value),
      ),
    },
    {
      label: '自定义接入',
      providers: visibleProviders.value.filter(
        (value) =>
          isApiProvider(value) &&
          props.connections?.find((item) => item.id === value)?.kind !==
            'local',
      ),
    },
    {
      label: '本地模型',
      providers: visibleProviders.value.filter(
        (value) =>
          props.connections?.find((item) => item.id === value)?.kind ===
          'local',
      ),
    },
  ].filter((group) => group.providers.length),
)
const position = usePopoverPosition(
  computed(() => visible.value && !props.embedded),
  280,
  props.compact ? 'above' : 'below',
  520,
  'fixed',
  props.compact ? 8 : 0,
)

/** 悬浮超长 CLI 名称时测量溢出宽度并触发左右滚动。
 * @param event 悬浮事件，目标节点为名称容器。
 */
function startBrandScroll(event: MouseEvent) {
  const box = event.currentTarget as HTMLElement | null
  const overflow = box ? box.scrollWidth - box.clientWidth : 0

  brandShift.value = overflow > 0 ? overflow : 0

  brandScrolling.value = overflow > 0
}

/** 移开鼠标后停止滚动并恢复省略显示。 */
function stopBrandScroll() {
  brandScrolling.value = false
}

/** 读取动态接入名称，原有 CLI 保持原名称。
 * @param provider 当前菜单项的入口标识。
 */
function label(provider: CliProvider) {
  return (
    props.connections?.find((value) => value.id === provider)?.name ||
    cliLabel(provider)
  )
}

/** 为辅助标签保留账号身份和自定义接入名称。
 * @param provider 当前菜单项的入口标识。
 */
function accountLabel(provider: CliProvider) {
  return isApiProvider(provider) ? label(provider) : cliAccountLabel(provider)
}

/** 使用模型对应的现有 CLI 图标。
 * @param provider 当前菜单项的入口标识。
 */
function icon(provider: CliProvider) {
  return cliConnectionIcon(provider, props.connections)
}

/** 仅内置账号需要显示 CLI 登录状态。
 * @param provider 当前菜单项。
 */
function authenticationState(provider: CliProvider) {
  return props.embedded && isApiProvider(provider)
    ? undefined
    : props.authentication?.[provider]
}

/** 收起菜单并打开接入配置，不切换当前会话。
 * @param local 是否打开本地模型管理。
 */
function configure(local = false) {
  visible.value = false

  if (local) {
    emit('configureLocal')
  } else {
    emit('configure')
  }
}

useOutsideDismiss(
  visible,
  props.embedded ? '.omni-dock, .omni-directory-actions' : '.cli-switcher',
)

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled && !props.embedded) {
      visible.value = false
    }
  },
)

watch(
  () => visible.value,
  (open, _previous, onCleanup) => {
    if (!open) {
      return
    }

    let timer: ReturnType<typeof setTimeout>

    /** 菜单可见期间持续同步后台任务，关闭或卸载时停止。 */
    function refreshActivity() {
      emit('refreshActivity')

      timer = setTimeout(refreshActivity, 5000)
    }

    refreshActivity()

    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)

/** 选中具体 CLI，父级在同一连接上切换并恢复其独立工作区。
 * @param provider 菜单中选中的 CLI。
 */
function select(provider: CliProvider) {
  visible.value = false

  if (props.disabled || props.loggingOut) {
    return
  }

  const state = authenticationState(provider)

  if (
    state === 'required' ||
    state === 'pending' ||
    (props.embedded && (state === 'preparing' || state === 'unavailable'))
  ) {
    emit('login', provider)
  } else if (provider !== props.provider || props.dormant) {
    emit('select', provider)
  }
}

/** 退出指定账号，保留菜单以直接显示请求进度和最新状态。
 * @param provider 点击退出的内置接入。
 */
function logout(provider: CliProvider) {
  if (
    props.disabled ||
    props.loggingOut ||
    props.busyProviders?.includes(provider)
  ) {
    return
  }

  emit('logout', provider)
}
</script>

<template>
  <view
    v-if="visibleProviders.length || canConfigure"
    class="cli-switcher"
    :class="{
      'cli-switcher--compact': compact,
      'cli-switcher--embedded': embedded,
    }"
    @keydown.esc="visible = false"
  >
    <button
      v-if="!embedded"
      :id="position.anchorId"
      hover-class="none"
      class="cli-trigger"
      :aria-label="'切换 CLI，当前 ' + accountLabel(provider)"
      :data-tooltip="'当前 ' + accountLabel(provider) + ' · 切换 CLI'"
      aria-haspopup="menu"
      :aria-expanded="visible"
      :disabled="disabled"
      @click="visible = !visible"
    >
      <AppIcon :name="icon(provider)" :size="18" />

      <text
        class="cli-brand"
        :class="{ scrolling: brandScrolling }"
        :style="brandStyle"
        @mouseenter="startBrandScroll"
        @mouseleave="stopBrandScroll"
        >{{ label(provider) }}</text
      >

      <AppIcon name="chevron" :size="10" class="cli-chevron" />
    </button>

    <view
      v-if="visible && !embedded"
      class="cli-dismiss"
      aria-hidden="true"
      @click="visible = false"
    />

    <MotionPresence
      :visible="visible"
      class="cli-menu"
      :style="
        embedded
          ? undefined
          : { ...position.style.value, overflowY: 'hidden', zIndex: '90' }
      "
      role="menu"
      aria-label="选择 CLI"
    >
      <view class="cli-options">
        <template v-for="group in providerGroups" :key="group.label">
          <view class="cli-group" role="group" :aria-label="group.label">
            <view
              v-for="item in group.providers"
              :key="item"
              class="cli-row"
              :class="{
                'cli-row--logging-out': item === loggingOut,
                'workspace-surface-control workspace-selection-surface':
                  item === provider && item !== loggingOut,
              }"
            >
              <button
                hover-class="none"
                class="cli-option"
                role="menuitemradio"
                :data-omni-keyboard="embedded ? '' : undefined"
                :tabindex="embedded && !disabled && !loggingOut ? 0 : undefined"
                :aria-checked="item === provider"
                :aria-label="
                  busyProviders?.includes(item)
                    ? accountLabel(item) + '，有会话正在执行'
                    : item === 'codex2' || item === 'codex3'
                      ? cliAccountLabel(item)
                      : undefined
                "
                :disabled="disabled || Boolean(loggingOut)"
                :aria-disabled="
                  embedded ? disabled || Boolean(loggingOut) : undefined
                "
                @click="select(item)"
              >
                <AppIcon :name="icon(item)" :size="18" :svg="embedded" />

                <text class="cli-name">{{ label(item) }}</text>

                <text
                  v-if="
                    authenticationState(item) === 'required' ||
                    (!embedded && authenticationState(item) === 'pending')
                  "
                  class="cli-auth-status"
                  >需登录</text
                >

                <text
                  v-else-if="authenticationState(item) === 'unavailable'"
                  class="cli-auth-status"
                  >暂不可用</text
                >
                <text
                  v-else-if="
                    embedded && authenticationState(item) === 'pending'
                  "
                  class="cli-auth-status"
                  >登录中</text
                >
                <text
                  v-else-if="
                    embedded && authenticationState(item) === 'preparing'
                  "
                  class="cli-auth-status"
                  >准备中</text
                >

                <AppIcon
                  v-if="busyProviders?.includes(item)"
                  name="refresh"
                  class="spinning cli-running"
                  :size="13"
                />

                <AppIcon v-if="item === provider" name="check" :size="14" />
              </button>

              <button
                v-if="
                  !isApiProvider(item) &&
                  logoutProviders?.includes(item) &&
                  authentication?.[item] === 'authenticated'
                "
                class="cli-logout"
                hover-class="none"
                role="menuitem"
                :data-omni-keyboard="embedded ? '' : undefined"
                :tabindex="
                  embedded &&
                  !disabled &&
                  !loggingOut &&
                  !busyProviders?.includes(item)
                    ? 0
                    : undefined
                "
                :aria-label="'退出 ' + cliAccountLabel(item) + ' 登录'"
                :data-tooltip="
                  busyProviders?.includes(item)
                    ? '请先结束任务再退出登录'
                    : undefined
                "
                :disabled="
                  disabled ||
                  Boolean(loggingOut) ||
                  busyProviders?.includes(item)
                "
                :aria-disabled="
                  embedded
                    ? disabled ||
                      Boolean(loggingOut) ||
                      busyProviders?.includes(item)
                    : undefined
                "
                @click="logout(item)"
              >
                <AppIcon
                  v-if="loggingOut === item"
                  name="refresh"
                  class="spinning"
                  :size="13"
                />

                <text>{{ loggingOut === item ? '退出中' : '退出' }}</text>
              </button>
            </view>
          </view>
        </template>
      </view>

      <view
        v-if="canConfigure && providerGroups.length"
        class="cli-divider"
        role="separator"
      />

      <button
        v-if="canConfigure"
        class="cli-option cli-configure"
        hover-class="none"
        role="menuitem"
        :data-omni-keyboard="embedded ? '' : undefined"
        :tabindex="embedded && !disabled ? 0 : undefined"
        :disabled="disabled"
        @click="configure(true)"
      >
        <AppIcon :name="embedded ? 'terminal' : 'plus'" :size="18" />

        <text class="cli-name">本地模型管理</text>
      </button>

      <button
        v-if="canConfigure"
        class="cli-option cli-configure"
        hover-class="none"
        role="menuitem"
        :data-omni-keyboard="embedded ? '' : undefined"
        :tabindex="embedded && !disabled ? 0 : undefined"
        :disabled="disabled"
        @click="configure()"
      >
        <AppIcon :name="embedded ? 'link' : 'plus'" :size="18" />

        <text class="cli-name">{{
          embedded ? 'API 接入管理' : 'API接入管理'
        }}</text>
      </button>
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.cli-switcher {
  min-width: 0;
}
.cli-switcher--compact {
  max-width: 135px;
}
.cli-switcher--compact .cli-trigger {
  min-height: 28px;
  padding: 2px 4px;
}
.cli-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 2px;
  color: var(--neutral-ee);
  white-space: nowrap;
}
.cli-brand {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 17px;
  font-weight: 600;
}
.cli-brand.scrolling {
  text-overflow: clip;
  animation: cli-brand-pan 3.6s ease-in-out infinite;
}
.cli-switcher--compact .cli-brand {
  font-size: 12px;
  font-weight: 500;
}
@keyframes cli-brand-pan {
  0%,
  12% {
    text-indent: 0;
  }
  45%,
  63% {
    text-indent: var(--brand-shift);
  }
  100% {
    text-indent: 0;
  }
}
.cli-chevron {
  transform: rotate(90deg);
}
.cli-dismiss {
  position: fixed;
  inset: 0;
  z-index: 89;
}
.cli-menu {
  display: flex;
  flex-direction: column;
  max-height: min(520px, calc(100dvh - 24px));
  overflow: hidden;
  padding: 6px 0;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-12);
  background: var(--attachment-background);
}
.cli-switcher--embedded .cli-menu {
  max-height: min(380px, calc(var(--viewport-height, 100vh) - 145px));
  padding: 0;
  border: 0;
  border-radius: var(--radius-none);
  background: var(--transparent);
}
.cli-switcher--embedded :is(.cli-options, .cli-group) {
  display: grid;
  gap: 4px;
}
.cli-switcher--embedded .cli-option {
  min-height: 34px;
  gap: 7px;
  padding: 5px 7px;
}
.cli-switcher--embedded .cli-logout {
  min-height: 34px;
}
.cli-options {
  min-height: 0;
  padding-left: 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.cli-auth-status {
  flex-shrink: 0;
  color: var(--neutral-aa);
  font-size: 12px;
}
.cli-group {
  padding-right: 6px;
}
.cli-row {
  display: flex;
  align-items: center;
  border-radius: var(--radius-8);
}
.cli-row:not(.workspace-selection-surface, .cli-row--logging-out):hover {
  background: var(--hover-08);
}
.cli-row .cli-option {
  flex: 1;
  min-width: 0;
  width: auto;
}
.cli-row .cli-option,
.cli-row .cli-logout {
  background: var(--transparent);
}
.cli-logout {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 36px;
  padding: 6px 8px;
  color: var(--neutral-aa);
  font-size: 12px;
}
.cli-logout:hover {
  color: var(--neutral-ee);
}
.cli-logout[disabled] {
  opacity: 0.45;
}
.cli-divider {
  flex-shrink: 0;
  height: 1px;
  margin: 4px 12px;
  background: var(--neutral-33);
}
.cli-option.cli-configure {
  position: relative;
  flex-shrink: 0;
  width: calc(100% - 16px);
  min-height: 42px;
  margin: 4px 8px 0;
  padding: 10px;
  border-radius: var(--radius-8);
}
.cli-option.cli-configure::before {
  position: absolute;
  top: -5px;
  right: 4px;
  left: 4px;
  height: 1px;
  background: var(--neutral-33);
  content: '';
}
.cli-option.cli-configure:hover {
  background: var(--hover-08);
}
.cli-configure + .cli-configure::before,
.cli-switcher--embedded .cli-option.cli-configure::before {
  display: none;
}
.cli-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 42px;
  padding: 10px;
  border-radius: var(--radius-8);
  text-align: left;
}
.cli-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cli-running {
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  .cli-brand.scrolling {
    animation: none;
    text-overflow: ellipsis;
  }
}
</style>
