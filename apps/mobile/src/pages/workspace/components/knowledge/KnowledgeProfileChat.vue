<script setup lang="ts">
import { ref } from 'vue'
import AppInput from '@/components/AppInput.vue'
import MarkdownContent from '@/components/MarkdownContent.vue'
import type { KnowledgeProfileChat } from '@coder/protocol/personalKnowledge'

const props = defineProps<{
  chat?: KnowledgeProfileChat | null
  disabled: boolean
}>()
const emit = defineEmits<{ question: [value: string]; link: [url: string] }>()
const question = ref('')

/** Submit the current question once while the profile is available. */
function send() {
  if (props.disabled || props.chat?.running || !question.value.trim()) {
    return
  }

  emit('question', question.value.trim())
}

/** Clear the input after the computer accepts a new question. */
function clearQuestion() {
  question.value = ''
}

defineExpose({ clearQuestion })
</script>

<template>
  <view class="knowledge-form knowledge-profile-chat">
    <text class="knowledge-subtitle">与画像交流</text>
    <text class="knowledge-muted">根据当前画像回答，沿用本轮分析的模型。</text>
    <view
      v-if="chat?.messages.length"
      class="knowledge-chat-history"
      aria-live="polite"
    >
      <view
        v-for="(entry, index) in chat.messages"
        :key="index"
        class="knowledge-chat-turn"
        :class="{ 'knowledge-chat-user': entry.role === 'user' }"
      >
        <text class="knowledge-label">{{
          entry.role === 'user' ? '你' : '画像'
        }}</text>
        <text v-if="entry.role === 'user'" class="knowledge-body">{{
          entry.text
        }}</text>
        <MarkdownContent
          v-else
          :source="entry.text"
          document-emphasis
          compact
          reply-layout
          hide-webpage-action
          @link="emit('link', $event)"
        />
      </view>
    </view>
    <text v-if="chat?.running" class="knowledge-muted" role="status"
      >画像正在回答…</text
    >
    <text v-if="chat?.error" class="error-text" role="alert">{{
      chat.error
    }}</text>
    <view class="knowledge-actions knowledge-chat-composer">
      <AppInput
        v-model="question"
        label="向画像提问"
        placeholder="例如：你为什么认为我偏好独立思考？"
        :maxlength="3000"
        :disabled="disabled || chat?.running"
        @confirm="send"
      />
      <button
        class="knowledge-primary"
        hover-class="none"
        :disabled="disabled || chat?.running || !question.trim()"
        @click="send"
      >
        提问
      </button>
    </view>
  </view>
</template>
