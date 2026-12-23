import { ref } from 'vue'
import { compileComponent } from './componentRenderer'

/** 隔离组件测试中的原生测量和文档事件，真实位置由浏览器测试覆盖。
 * @param path 侧栏组件路径。
 * @param mocks 当前场景依赖。
 * @param globals 平台测试环境。
 * @param platform uni-app 编译平台。
 */
export function compileSidebarComponent(
  path: URL,
  mocks: Record<string, unknown> = {},
  globals: Record<string, unknown> = {},
  platform?: 'app' | 'h5',
) {
  return compileComponent(
    path,
    {
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({
          anchorId: 'sidebar-test',
          style: ref({ position: 'fixed' }),
          update: () => {},
        }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
      ...mocks,
    },
    globals,
    platform,
  )
}
