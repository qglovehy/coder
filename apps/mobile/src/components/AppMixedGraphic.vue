<script lang="ts">
import { defineComponent } from 'vue'
// #ifdef H5
import { watch } from 'vue'
// #endif

export default defineComponent({
  props: {
    request: { type: String, required: true },
  },
  emits: { failed: (request: string) => typeof request === 'string' },
  // #ifdef H5
  /** Load charts on demand and cancel stale draws on change or unmount. */
  mounted() {
    watch(
      () => this.request,
      async (request, _previous, onCleanup) => {
        let cancelled = false
        let dispose: (() => void) | undefined

        onCleanup(() => {
          cancelled = true

          dispose?.()
        })

        try {
          const { mountMixedGraphic } = await import('./mixedAnswerGraphics')

          if (!cancelled) {
            dispose = mountMixedGraphic(this.$el, request, false, () =>
              this.fail(request),
            )
          }
        } catch {
          if (!cancelled) {
            this.fail(request)
          }
        }
      },
      { immediate: true },
    )
  },
  // #endif
  methods: {
    /** Use the text alternative if the current view cannot render the graphic.
     * @param request Request whose graphic could not be rendered.
     */
    fail(request: string) {
      this.$emit('failed', request)
    },
  },
})
</script>

<template>
  <!-- #ifdef H5 -->
  <view class="mixed-graphic" />
  <!-- #endif -->
  <!-- #ifdef APP-PLUS -->
  <!-- @vue-ignore -->
  <view
    class="mixed-graphic"
    :graphic="request"
    :change:graphic="drawing.draw"
  />
  <!-- #endif -->
</template>

<!-- #ifdef APP-PLUS -->
<script module="drawing" lang="renderjs">
import { mountMixedGraphic } from './mixedAnswerGraphics'

export default {
  /** Release rendering resources when the App view unmounts. */
  beforeUnmount() {
    this.disposeGraphic?.()
  },
  methods: {
    /** Mount the graphic in the App's DOM-backed view layer.
     * @param request Serialized graphic and theme.
     * @param _previous Previously drawn request.
     * @param owner Logic-layer component bridge.
     * @param instance Render-layer reference to the graph container.
     */
    draw(request, _previous, owner, instance) {
      this.disposeGraphic?.()

      try {
        this.disposeGraphic = mountMixedGraphic(instance?.$el || owner?.$el, request, true, () =>
          owner.callMethod('fail', request),
        )
      } catch {
        owner.callMethod('fail', request)
      }
    },
  },
}
</script>
<!-- #endif -->

<style scoped>
.mixed-graphic {
  display: block;
  width: 100%;
  height: var(--mixed-graphic-height, 280px);
  min-width: 0;
}
</style>
