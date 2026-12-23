# @coder/mixed-answer

将 Markdown 和 `coder-mixed-v1` 围栏解析成可显示的组件，同时保留可复制的 Markdown。核心入口为 ESM，附带 TypeScript 声明，无运行时依赖。Vue 入口面向 Vue 3 和 uni-app，需要支持 TypeScript 和 Vue 单文件组件的编译环境。

## 解析答复

```js
import {
  conversationAnswer,
  conversationMixedInstruction,
  conversationStreamingMarkdown,
} from '@coder/mixed-answer'

const instruction = conversationMixedInstruction()
const source = [
  '本次任务',
  '```coder-mixed-v1',
  JSON.stringify({ type: 'toolSteps', items: [{ label: '核对清单', state: 'waiting' }] }),
  '```',
].join('\n')

const preview = conversationStreamingMarkdown(source)
const { text, presentation } = conversationAnswer(source)
```

将 `instruction` 放入模型提示。流式接收时传入截至当前的完整文本。结束后用 `conversationAnswer` 解析一次，同时保存 `text` 和可选的 `presentation`。附件作为第二个参数传入，仅提供本轮允许展示的图片。收到外部保存的数据时，用 `validateMixedAnswer(value, allowedCitations, allowedImages, allowedLinks)` 重新校验。缺少有效排版时显示 `text`。

## Vue 渲染

```vue
<script setup lang="ts">
import { computed } from 'vue'
import { conversationAnswer } from '@coder/mixed-answer'
import MixedAnswer from '@coder/mixed-answer/vue'

const props = defineProps<{ source: string }>()
const result = computed(() => conversationAnswer(props.source))
</script>
<template>
  <MixedAnswer v-if="result.presentation" :answer="result.presentation" />
  <text v-else selectable>{{ result.text }}</text>
</template>
```

默认按文本显示 Markdown 和图表内容。通过 `provide(mixedHost, { MarkdownContent, MixedAnswerGraphic })` 接入应用的富文本和图表组件。`mixedHost` 和可选实现的类型 `MixedHost` 来自 `@coder/mixed-answer/vue/host`。应用还可以传入 `loadImage(id)`，监听 `link`、`read-webpage` 事件，并自行检查访问权限。工具步骤和提醒草稿只负责展示，不能作为执行或确认的依据。

## 开发与发布

仓库内用 `@coder/mixed-answer/source` 直接加载 TypeScript 源码。外部项目从根入口导入编译后的核心。新增组件时同步更新 `MixedAnswerBlock`、字段校验和清理、`mixedAnswerExamples`、Markdown 输出及 `vue/MixedAnswerContent.vue` 的渲染分支。`metrics` 用于并排展示多项带不同单位的读数，适合内存、CPU、网络和价格等结果。

在包目录运行 `npm test` 检查核心入口。发布前核实 npm 组织、名称权限和许可证，运行 `npm pack --dry-run` 检查清单。`prepack` 会生成 `dist`。发布内容包含核心、声明、Vue 源码和说明文档。
