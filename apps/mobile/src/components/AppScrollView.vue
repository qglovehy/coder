<script setup lang="ts">
import {
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
} from 'vue'

withDefaults(
  defineProps<{
    scrollY?: boolean | string
    scrollX?: boolean | string
    scrollIntoView?: string
    scrollWithAnimation?: boolean
  }>(),
  {
    scrollY: false,
    scrollX: false,
    scrollIntoView: '',
    scrollWithAnimation: false,
  },
)
const emit = defineEmits<{ scroll: [event: ScrollEvent] }>()
const ready = ref(false)
const scrollTop = ref(0)
const scrollLeft = ref(0)
let savedScrollTop = 0
let savedScrollLeft = 0
let revision = 0
let disposed = false

interface ScrollEvent {
  detail: {
    scrollTop: number
    scrollLeft?: number
    scrollHeight: number
    scrollWidth?: number
  }
}

/** 等待内部节点挂载，避免 uni scroll-view 在激活阶段访问空引用。 */
async function enableScrolling() {
  const ticket = ++revision

  ready.value = false

  await nextTick()

  if (disposed || ticket !== revision) {
    return
  }

  scrollTop.value = savedScrollTop

  scrollLeft.value = savedScrollLeft

  ready.value = true
}

/** 页面停用或卸载时取消尚未完成的滚动初始化。 */
function disableScrolling() {
  revision++

  ready.value = false
}

/** 记录位置供页面再次激活时恢复，不把用户滚动事件反向写回原生滚动指令。
 * @param event uni scroll-view 返回的滚动位置。
 */
function onScroll(event: ScrollEvent) {
  if (!event.detail) {
    return
  }
  const top = event.detail.scrollTop
  const left = event.detail.scrollLeft

  if (typeof top === 'number' && Number.isFinite(top)) {
    savedScrollTop = top
  }

  if (typeof left === 'number' && Number.isFinite(left)) {
    savedScrollLeft = left
  }

  emit('scroll', event)
}

/** 显式驱动原生滚动位置，普通滚动事件仍只记录位置。
 * @param top 目标纵向滚动位置。
 */
async function scrollTo(top: number) {
  if (!ready.value || disposed || !Number.isFinite(top)) {
    return
  }
  const ticket = revision
  const destination = Math.max(0, top)

  if (scrollTop.value === destination && savedScrollTop !== destination) {
    scrollTop.value = savedScrollTop

    await nextTick()
  }

  if (ticket === revision && ready.value && !disposed) {
    scrollTop.value = destination
  }
}

defineExpose({ scrollTo })

onMounted(enableScrolling)

onActivated(enableScrolling)

onDeactivated(disableScrolling)

onBeforeUnmount(() => {
  disposed = true

  disableScrolling()
})
</script>

<template>
  <scroll-view
    :scroll-y="ready && scrollY"
    :scroll-x="ready && scrollX"
    :scroll-top="ready ? scrollTop : 0"
    :scroll-left="ready ? scrollLeft : 0"
    :scroll-into-view="ready ? scrollIntoView : ''"
    :scroll-with-animation="scrollWithAnimation"
    @scroll="onScroll"
  >
    <slot />
  </scroll-view>
</template>
