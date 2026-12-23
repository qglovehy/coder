<script setup lang="ts" generic="T extends { key: string }">
import AppScrollView from '@/components/AppScrollView.vue'
import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'

const props = defineProps<{
  rows: T[]
  revision?: number
  singleScreen?: boolean
}>()
const emit = defineEmits<{
  following: [value: boolean]
  anchor: [key: string]
}>()
const instance = getCurrentInstance()
const prefix = 'chat-' + instance?.uid
const viewport = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const nativeViewport = ref<InstanceType<typeof AppScrollView> | null>(null)
const intoView = ref('')
const tailId = prefix + '-tail'
const contentId = prefix + '-content'
const bottomTolerance = 2
const followingTolerance = 24
let disposed = false
let positionTicket = 0
let scrollTimer: ReturnType<typeof setTimeout> | undefined
let measureTimer: ReturnType<typeof setTimeout> | undefined
let resizeObserver: ResizeObserver | undefined
let scrollTop = 0
let measureTicket = 0
let followingLatest = true
let lastScrollLimit = 0
// #ifdef APP-PLUS
let nativeViewportHeight = 0
// #endif

// #ifdef H5
/** 网页单屏已停在末尾时，随消息或视口尺寸更新保持末尾可见。 */
function onResize() {
  const element = viewport.value

  if (element && element.clientHeight > 0) {
    const frame = element.parentElement
    const workspace = frame?.closest('.omni-workspace')

    if (props.singleScreen && frame && workspace) {
      // 从消息框原来的下边缘量到底部，包含附件、引导队列和工具栏。
      const overlap = Math.max(
        0,
        workspace.getBoundingClientRect().bottom -
          frame.getBoundingClientRect().bottom,
      )

      frame.style.setProperty('--omni-log-overlap', overlap + 'px')
    }

    const scrollLimit = Math.max(0, element.scrollHeight - element.clientHeight)
    const bottomDistance = scrollLimit - element.scrollTop

    if (scrollLimit < lastScrollLimit && bottomDistance <= bottomTolerance) {
      followingLatest = true
    }

    lastScrollLimit = scrollLimit

    if (
      props.singleScreen &&
      followingLatest &&
      bottomDistance > bottomTolerance
    ) {
      element.scrollTop = lastScrollLimit
    }
  }

  scheduleMeasurement()
}
// #endif

/** 展开执行详情或定位旧消息时，保留当前阅读位置。 */
function pauseFollowing() {
  followingLatest = false
}

/** 判断消息末尾是否已显示，单屏聊天保留返回入口直到接近滚动边界。
 * @param distance 当前滚动位置到聊天底部的距离。
 */
function isAtLatest(distance: number) {
  return props.singleScreen ? distance <= bottomTolerance : distance < 80
}

/** 按当前和上次测量的底部位置区分翻历史与新内容撑高。
 * @param top 当前滚动位置。
 * @param limit 当前滚动区的底部位置。
 */
function updateFollowingFromScroll(top: number, limit: number) {
  followingLatest =
    limit - top <= bottomTolerance ||
    (followingLatest && lastScrollLimit - top <= followingTolerance)
}

/** 测量实际底部距离，全能模式停在末尾时跟随新增的内容。 */
function measurePosition() {
  const ticket = ++measureTicket

  // #ifdef H5
  if (viewport.value) {
    const element = viewport.value

    emit(
      'following',
      isAtLatest(
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
  }
  // #endif
  // #ifndef H5

  const query = uni
    .createSelectorQuery()
    .in(instance?.proxy)

  query.select('#' + prefix).boundingClientRect()

  query.select('#' + contentId).boundingClientRect()

  query.exec((results) => {
    if (disposed || ticket !== measureTicket) {
      return
    }
    const [frame, body] = (results ?? []) as ({ height: number } | null)[]

    if (frame && frame.height > 0 && body) {
      const limit = Math.max(0, body.height - frame.height)
      const latest = isAtLatest(limit - scrollTop)

      // #ifdef APP-PLUS
      nativeViewportHeight = frame.height

      lastScrollLimit = limit

      if (props.singleScreen && followingLatest && !latest) {
        void nativeViewport.value?.scrollTo(limit)
      }
      // #endif

      emit('following', latest)
    }
  })
  // #endif
}

/** 合并密集输出的尺寸查询，持续输出期间也按间隔更新按钮。 */
function scheduleMeasurement() {
  if (disposed || measureTimer !== undefined) {
    return
  }

  measureTimer = setTimeout(() => {
    measureTimer = undefined

    if (!disposed) {
      measurePosition()
    }
  }, 50)
}

/** 返回普通列表中已挂载消息的 DOM 标识。
 * @param key 消息的稳定标识。
 */
function rowId(key: string) {
  return prefix + '-row-' + props.rows.findIndex((row) => row.key === key)
}

/** 用户主动滚动时停止程序定位，允许继续阅读旧内容。 */
function releaseTarget() {
  positionTicket++

  intoView.value = ''
}

/** 定位已经完整挂载的消息，不触发历史请求。
 * @param key 目标消息的稳定标识。
 */
async function scrollToKey(key: string) {
  const ticket = ++positionTicket

  intoView.value = ''

  await nextTick()

  if (disposed || ticket !== positionTicket) {
    return
  }
  const id = rowId(key)

  // #ifdef H5
  const target = content.value?.querySelector<HTMLElement>('[id="' + id + '"]')
  const element = viewport.value

  if (element && target) {
    pauseFollowing()

    element.scrollTop +=
      target.getBoundingClientRect().top -
      (element.parentElement ?? element).getBoundingClientRect().top
  }

  // #endif
  // #ifndef H5
  pauseFollowing()

  intoView.value = id

  // #endif
  emit('anchor', key)
}

/** 首次加载或用户点击时定位到最新，并恢复网页单屏的底部跟随。 */
async function scrollToBottom() {
  const ticket = ++positionTicket

  intoView.value = ''

  await nextTick()

  if (disposed || ticket !== positionTicket) {
    return
  }

  // #ifdef H5
  if (viewport.value) {
    const { scrollHeight, clientHeight } = viewport.value

    followingLatest = true

    lastScrollLimit = Math.max(0, scrollHeight - clientHeight)

    viewport.value.scrollTop = lastScrollLimit
  }

  // #endif
  // #ifndef H5
  followingLatest = true

  intoView.value = tailId

  // #ifdef APP-PLUS
  if (props.singleScreen) {
    scheduleMeasurement()
  }
  // #endif

  // #endif

  emit('anchor', props.rows[props.rows.length - 1]?.key || '')

  emit('following', true)
}

/** 只读取可见位置以更新目录和回到最新按钮，不改变滚动位置。
 * @param event 浏览器或平台滚动事件。
 */
function onScroll(
  event: Event | { detail: { scrollTop: number; scrollHeight: number } },
) {
  // 手动定位只生效一次，后续内容更新不能继续吸附这个目标。
  intoView.value = ''

  // #ifdef H5
  if (viewport.value && content.value) {
    const element = viewport.value
    const top = element.scrollTop
    const limit = element.scrollHeight - element.clientHeight
    const bottomDistance = limit - top

    updateFollowingFromScroll(top, limit)

    emit('following', isAtLatest(bottomDistance))
    const edge = (element.parentElement ?? element).getBoundingClientRect().top
    const visible = [...content.value.children].find(
      (row) => row.getBoundingClientRect().bottom > edge + 1,
    ) as HTMLElement | undefined

    emit('anchor', visible?.dataset.key || '')
  }
  // #endif
  // #ifndef H5
  const detail = (
    event as { detail: { scrollTop: number; scrollHeight: number } }
  ).detail

  // #ifdef APP-PLUS
  if (props.singleScreen && nativeViewportHeight > 0) {
    const limit = Math.max(0, detail.scrollHeight - nativeViewportHeight)

    updateFollowingFromScroll(detail.scrollTop, limit)

    lastScrollLimit = limit

    emit('following', isAtLatest(limit - detail.scrollTop))
  }
  // #endif

  scrollTop = detail.scrollTop

  measureTicket++

  scheduleMeasurement()

  clearTimeout(scrollTimer)

  scrollTimer = setTimeout(() => {
    if (disposed) {
      return
    }

    uni
      .createSelectorQuery()
      .in(instance?.proxy)
      .select('#' + prefix)
      .boundingClientRect()
      .selectAll('.chat-row')
      .boundingClientRect()
      .exec((results) => {
        if (disposed) {
          return
        }
        const frame = results[0] as { top: number; height: number } | null
        const rows = results[1] as
          { top: number; bottom: number; id: string }[] | null

        const row = frame && rows?.find((item) => item.bottom > frame.top + 1)
        const index = row ? Number(row.id.slice((prefix + '-row-').length)) : -1

        if (index >= 0) {
          emit('anchor', props.rows[index]?.key || '')
        }
      })
  }, 100)
  // #endif
}

watch(
  [
    () => props.rows,
    () => props.rows.length,
    () => props.revision,
    () => props.singleScreen,
  ],
  () => {
    intoView.value = ''

    scheduleMeasurement()
  },
  { flush: 'post' },
)

// 每个会话挂载时定位一次，网页单屏由当前位置决定是否继续跟随。
onMounted(() => {
  void scrollToBottom()

  // #ifdef APP-PLUS
  if (typeof uni !== 'undefined') {
    uni.onWindowResize?.(scheduleMeasurement)
  }
  // #endif

  // #ifdef H5
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onResize)

    if (viewport.value) {
      resizeObserver.observe(viewport.value)

      const frame = viewport.value.parentElement

      if (frame) {
        resizeObserver.observe(frame)
      }
    }

    if (content.value) {
      resizeObserver.observe(content.value)
    }
  }
  // #endif
})

onBeforeUnmount(() => {
  disposed = true

  positionTicket++

  measureTicket++

  clearTimeout(scrollTimer)

  clearTimeout(measureTimer)

  resizeObserver?.disconnect()

  // #ifdef APP-PLUS
  if (typeof uni !== 'undefined') {
    uni.offWindowResize?.(scheduleMeasurement)
  }
  // #endif
})

defineExpose({ scrollToKey, scrollToBottom, pauseFollowing, scheduleMeasurement })
</script>

<template>
  <view
    class="chat-scroll-frame"
    :class="{ 'chat-scroll-frame-single': singleScreen }"
  >
    <!-- #ifdef H5 -->
    <component
      :is="'div'"
      :id="prefix"
      ref="viewport"
      class="chat-viewport"
      @scroll="onScroll"
      @wheel.passive="releaseTarget"
      @touchstart.passive="releaseTarget"
      @pointerdown="releaseTarget"
    >
      <component :is="'div'" :id="contentId" ref="content" class="chat-content">
        <slot name="before" />
        <view
          v-for="(row, index) in rows"
          :id="prefix + '-row-' + index"
          :key="row.key"
          class="chat-row"
          :data-key="row.key"
        >
          <slot :row="row" />
        </view>
        <view :id="tailId" />
      </component>
    </component>
    <!-- #endif -->
    <!-- #ifndef H5 -->
    <AppScrollView
      :id="prefix"
      ref="nativeViewport"
      scroll-y
      class="chat-viewport"
      :scroll-into-view="intoView"
      :scroll-with-animation="false"
      @scroll="onScroll"
      @touchstart="releaseTarget"
    >
      <view :id="contentId" class="chat-content">
        <slot name="before" />
        <view
          v-for="(row, index) in rows"
          :id="prefix + '-row-' + index"
          :key="row.key"
          class="chat-row"
        >
          <slot :row="row" />
        </view>
        <view :id="tailId" />
      </view>
    </AppScrollView>
    <!-- #endif -->
  </view>
</template>

<style scoped lang="scss">
.chat-scroll-frame {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.chat-viewport {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow-y: auto;
}
/* #ifdef H5 || APP-PLUS */
.chat-scroll-frame-single {
  overflow: visible;
}
.chat-scroll-frame-single > .chat-viewport {
  top: calc(-1 * var(--omni-chat-top-overlap, 0px));
  bottom: calc(-1 * var(--omni-log-overlap, 0px));
  height: auto;
  scroll-padding-block: var(--omni-chat-top-overlap, 0px)
    var(--omni-log-overlap, 0px);
}
.chat-scroll-frame-single .chat-content {
  padding-block-start: var(--omni-chat-top-overlap, 0px);
  padding-block-end: var(--omni-log-overlap, 0px);
}
/* #endif */
/* #ifdef APP-PLUS */
.chat-scroll-frame-single > .chat-viewport {
  height: calc(
    100% + var(--omni-chat-top-overlap, 0px) + var(--omni-log-overlap, 0px)
  );
  overflow: hidden;
}
/* #endif */
.chat-row {
  display: flex;
  flex-direction: column;
}
</style>
