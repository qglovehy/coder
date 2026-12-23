import { reactive, ref } from 'vue'
import { storeStorage } from '@/store/storage'
import { message } from '@/services/message'

const storageKey = 'coder:workspace-omni-mode:v1'
const panelPinKeys = {
  progress: 'coder:workspace-omni-progress-pin:v1',
  history: 'coder:workspace-omni-history-pin:v1',
}

export type OmniFloatingPanel = keyof typeof panelPinKeys
export type OmniTemporaryPanel = OmniFloatingPanel | 'features'
export type OmniDockPanel =
  | 'directory'
  | 'models'
  | 'more'
  | 'overflow'
  | 'dock-context'
  | 'overflow-context'
export const omniFloatingPanels = ['progress', 'history'] as const

/** 保存单屏模式的显示偏好，独立于工作区业务存档。
 * @param restore 是否恢复上次的工作区模式。专用入口可以直接进入自己的页面。
 */
export function useOmniMode(restore: boolean) {
  const active = ref(restore)
  const panelPins = reactive({ progress: false, history: false })

  try {
    if (restore) {
      active.value = storeStorage.read(storageKey) !== 'basic'
    }

    for (const panel of omniFloatingPanels) {
      panelPins[panel] = storeStorage.read(panelPinKeys[panel]) === 'pinned'
    }
  } catch {
    // 存储不可用时沿用工作区的默认显示状态。
  }

  /** 切换显示方式。
   * @param value 是否显示单屏模式。
   */
  function setActive(value: boolean) {
    active.value = value

    try {
      storeStorage.write(storageKey, value ? 'omni' : 'basic')
    } catch {
      message.warning('本次已切换，无法保存下次启动的模式')
    }
  }

  /** 保存浮动面板的固定偏好。
   * @param panel 要保存的面板。
   * @param pinned 是否固定面板。
   */
  function setPanelPinned(panel: OmniFloatingPanel, pinned: boolean) {
    panelPins[panel] = pinned

    try {
      storeStorage.write(panelPinKeys[panel], pinned ? 'pinned' : 'unpinned')
    } catch {
      message.warning('本次已切换，无法保存面板的固定状态')
    }
  }

  return { active, setActive, panelPins, setPanelPinned }
}
