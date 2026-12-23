import { nextTick, onBeforeUnmount, onMounted } from 'vue'

/** 首个 H5 页面完成布局并绘制后再移除入口遮罩，避免整页跳转时露出空白。 */
export function useStartupCover() {
  // #ifdef H5
  let disposed = false
  let frame = 0
  let fallback: ReturnType<typeof setTimeout> | undefined

  /** 页面已经挂载，后台窗口也可以撤掉遮罩。 */
  function ready() {
    cancelAnimationFrame(frame)

    clearTimeout(fallback)

    window.dispatchEvent(new Event('coder:page-ready'))
  }

  onMounted(async () => {
    if (!document.getElementById('startup-cover')) {
      return
    }

    await nextTick()

    if (disposed) {
      return
    }

    if (document.hidden) {
      ready()

      return
    }

    // 若窗口随后隐藏或最小化，浏览器可能暂停动画帧。
    fallback = setTimeout(ready, 100)

    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(ready)
    })
  })

  onBeforeUnmount(() => {
    disposed = true

    cancelAnimationFrame(frame)

    clearTimeout(fallback)
  })
  // #endif
}
