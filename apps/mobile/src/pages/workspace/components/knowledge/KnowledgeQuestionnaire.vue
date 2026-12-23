<script setup lang="ts">
import { computed, ref } from 'vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'

defineProps<{ disabled: boolean }>()
const emit = defineEmits<{ save: [text: string] }>()
const groups = [
  {
    names: ['E', 'I'],
    items: [
      ['与人一起活动后更有精神', '独处一会儿后恢复精神'],
      ['讨论时边说边整理思路', '想清楚了再开口'],
      ['到新场合会主动认识别人', '先观察，再找熟悉的话题'],
      ['想法成形前就找人聊', '先自己琢磨，再分享想法'],
    ],
  },
  {
    names: ['S', 'N'],
    items: [
      ['先了解事实和具体步骤', '先了解全局和可能性'],
      ['用成熟方法解决眼前问题', '尝试新的解法或组合'],
      ['复述经历时记得细节', '复述经历时强调意义'],
      ['学习时偏爱具体实例', '学习时偏爱模型与类比'],
    ],
  },
  {
    names: ['T', 'F'],
    items: [
      ['决策时先看一致的原则', '决策时先看对具体人的影响'],
      ['反馈先讲问题和解决办法', '反馈先考虑对方的感受'],
      ['争论时先厘清推理', '争论时先了解彼此的关切'],
      ['取舍时重视可复核的标准', '取舍时重视关系和价值观'],
    ],
  },
  {
    names: ['J', 'P'],
    items: [
      ['先定计划再行动', '在行动中形成计划'],
      ['倾向尽早确定选项', '想给变化保留空间'],
      ['按预定顺序完成事项', '按当前情况调整顺序'],
      ['截止前留出收尾时间', '接近截止时集中完成'],
    ],
  },
]
const questions = groups.flatMap(({ items }) => items)
const options = [
  { value: 'a', label: '偏 A' },
  { value: 'both', label: '都像' },
  { value: 'b', label: '偏 B' },
]
const answers = ref<string[]>([])
const completed = computed(() => answers.value.filter(Boolean).length)

/** Save the original answers and a transparent, informal type tendency. */
function save() {
  if (completed.value !== questions.length) {
    return
  }

  const type = groups
    .map(({ names }, group) => {
      const score = answers.value
        .slice(group * 4, group * 4 + 4)
        .reduce(
          (sum, value) => sum + (value === 'a' ? 1 : value === 'b' ? -1 : 0),
          0,
        )

      return score === 0 ? 'X' : names[score > 0 ? 0 : 1]
    })
    .join('')
  const record = questions.map(
    ([a, b], index) =>
      index +
      1 +
      '. A：' +
      a +
      '；B：' +
      b +
      '；选择：' +
      ({ a: 'A', b: 'B', both: '都像' }[answers.value[index]] || ''),
  )

  emit(
    'save',
    '四维人格倾向自评（非标准化）\n倾向组合：' +
      type +
      '。X 表示该维度平衡。\n\n' +
      record.join('\n'),
  )
}
</script>

<template>
  <view class="knowledge-form">
    <text class="knowledge-muted"
      >四维人格倾向自评 · 非标准化 · {{ completed }}/16</text
    >
    <view
      v-for="([a, b], index) in questions"
      :key="a"
      class="knowledge-question"
    >
      <text>{{ index + 1 }}. A {{ a }} / B {{ b }}</text>
      <AppSegmentedControl
        v-model="answers[index]"
        :label="'第 ' + (index + 1) + ' 题'"
        :options="options"
      />
    </view>
    <button
      class="knowledge-primary"
      hover-class="none"
      :disabled="disabled || completed < 16"
      @click="save"
    >
      保存自评到资料库
    </button>
  </view>
</template>
