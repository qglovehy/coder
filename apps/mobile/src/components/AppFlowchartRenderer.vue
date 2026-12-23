<script lang="ts">
import { defineComponent } from 'vue'

export default defineComponent({
  props: {
    request: { type: String, required: true },
  },
  emits: {
    rendered: (result: { request: string; images: string[] }) =>
      typeof result.request === 'string' && Array.isArray(result.images),
  },
  methods: {
    /** 接收原生 WebView 渲染完成的图片。
     * @param result 源码请求及对应的独立图片地址。
     */
    receiveFlowcharts(result: { request: string; images: string[] }) {
      this.$emit('rendered', result)
    },
  },
})
</script>

<template>
  <!-- #ifdef APP-PLUS -->
  <!-- @vue-ignore -->
  <view
    style="display: none"
    :flowcharts="request"
    :change:flowcharts="diagram.render"
  />
  <!-- #endif -->
</template>

<!-- #ifdef APP-PLUS -->
<script module="diagram" lang="renderjs">
import { flowchartImage } from '../services/mermaidDiagram'

export default {
  methods: {
    /** 在能够访问 DOM 的 App 视图层排版流程图。
     * @param request 当前消息中闭合的流程图源码列表及界面主题。
     * @param previous 上一次请求。
     * @param owner 提供逻辑层回调的组件。
     */
    async render(request, previous, owner) {
      this.latestRequest = request

      if (!request || request === previous) {
        return
      }
      const { sources, theme } = JSON.parse(request)
      const images = await Promise.all(
        sources.map((source) => flowchartImage(source, theme)),
      )

      if (this.latestRequest === request) {
        owner.callMethod('receiveFlowcharts', { request, images })
      }
    },
  },
}
</script>
<!-- #endif -->
