import { defineStore } from 'pinia'
import { APP_LOCK_STORAGE_KEY, createAppLock } from '../services/appLock'
import { nativeFingerprint } from '../services/fingerprint'
import {
  authenticateDeviceCredential,
  deviceCredentialUnavailable,
} from '../services/deviceCredential'
import { applicationLocked, isAndroidApp } from '../services/platform'
import { storeStorage } from './storage'
import { recordActivity } from '../services/activityLog'

/** 共享应用锁状态与认证请求，界面与生命周期不会并发启动识别。 */
export const useAppLockStore = defineStore('appLock', () =>
  createAppLock({
    native: isAndroidApp(),
    locked: applicationLocked,
    read: () => storeStorage.read(APP_LOCK_STORAGE_KEY),
    write: (value) => {
      storeStorage.write(APP_LOCK_STORAGE_KEY, value)

      recordActivity('ui.settings_saved', {
        setting: 'appLock',
        enabled: JSON.parse(value).enabled === true,
      })
    },
    fingerprint: nativeFingerprint,
    credentialUnavailable: deviceCredentialUnavailable,
    credential: authenticateDeviceCredential,
    now: Date.now,
  }),
)
