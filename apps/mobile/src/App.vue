<script setup lang="ts">
import { useConnectionLifecycle } from './composables/useConnectionLifecycle'
import { useLocalSetup } from './composables/useLocalSetup'
import { useAppLockLifecycle } from './composables/useAppLockLifecycle'
import { useIncomingShares } from './composables/useIncomingShares'
import { useActivityLifecycle } from './composables/useActivityLifecycle'
import { onLaunch, onShow } from '@dcloudio/uni-app'
import {
  initializeAttachmentPermissions,
  initializeFileAccessGuide,
} from './services/attachmentPermissions'
import { message } from './services/message'
import './styles/theme.css'
import './styles/theme-shape.css'
import './styles/root.css'
import './styles/codex.scss'
import './pages/workspace/omni/omni.css'
import './styles/liquid-glass.css'
// #ifdef H5
import { onMounted, onBeforeUnmount } from 'vue'
import { installTooltips } from './services/tooltips'
import './styles/tooltips.css'
// #endif
// #ifdef APP-PLUS
import {
  startNativeRecording,
  readNativeRecording,
  stopNativeRecording,
  pendingNativeShares,
  acknowledgeNativeShare,
  postNativeNotification,
  cancelNativeNotification,
  checkNativeDeviceCredential,
  startNativeDeviceCredential,
  readNativeDeviceCredential,
  cancelNativeDeviceCredential,
} from '@/uni_modules/coder-native'
import { installAndroidNativeBridge } from './services/nativeBridge'

installAndroidNativeBridge({
  startRecording: startNativeRecording,
  readRecording: readNativeRecording,
  stopRecording: stopNativeRecording,
  pendingShares: pendingNativeShares,
  acknowledgeShare: acknowledgeNativeShare,
  postNotification: postNativeNotification,
  cancelNotification: cancelNativeNotification,
  checkDeviceCredential: checkNativeDeviceCredential,
  startDeviceCredential: startNativeDeviceCredential,
  readDeviceCredential: readNativeDeviceCredential,
  cancelDeviceCredential: cancelNativeDeviceCredential,
})

// #endif

useLocalSetup()

// H5 路由就绪后会回写初始地址，完成首次导航后再次移除临时连接参数。
onLaunch(useLocalSetup)

useConnectionLifecycle()

useActivityLifecycle()

useAppLockLifecycle()

useIncomingShares()

// #ifdef H5
let stopTooltips: (() => void) | undefined

onMounted(() => {
  stopTooltips = installTooltips()
})

onBeforeUnmount(() => {
  stopTooltips?.()
})
// #endif

onShow(() => {
  void initializeAttachmentPermissions()
    .then((access) => {
      if (access === 'partial') {
        message.warning(
          '已允许部分照片；自动截图提醒需要在系统权限设置中允许所有照片',
        )
      }
    })
    .catch((error: unknown) => {
      message.warning(
        error instanceof Error
          ? error.message
          : '请在系统设置中允许读取照片和文件',
      )
    })
    .then(initializeFileAccessGuide)
    .catch(() =>
      message.warning('文件访问说明读取失败，请在设置中查看文件权限入口'),
    )
})
</script>

<style>
page {
  background: var(--surface-canvas);
  color: var(--neutral-e8);
}
</style>
