<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import {
  pickAttachments,
  type PickedAttachment,
} from '@/services/attachmentPicker'

const props = defineProps<{
  label: string
  disabled?: boolean
  accept?: string
  maxBytes?: number
}>()
const emit = defineEmits<{
  selected: [file: PickedAttachment]
  picking: [value: boolean]
  error: [message: string]
}>()
const picking = ref(false)
let active = true

onBeforeUnmount(() => {
  active = false
})

/** Select one file and transfer ownership of its temporary data to the caller. */
async function selectFile() {
  if (picking.value || props.disabled) {
    return
  }

  picking.value = true

  emit('picking', true)

  try {
    const [file, ...rest] = await pickAttachments('file', {
      accept: props.accept,
      multiple: false,
      maxBytes: props.maxBytes,
    })

    rest.forEach((item) => item.dispose())

    if (!file) {
      return
    }

    if (!active) {
      file.dispose()
    } else if (props.maxBytes !== undefined && file.size > props.maxBytes) {
      file.dispose()

      emit('error', '所选文件超过大小限制')
    } else {
      emit('selected', file)
    }
  } catch (cause) {
    if (active) {
      emit('error', cause instanceof Error ? cause.message : '无法读取所选文件')
    }
  } finally {
    picking.value = false

    if (active) {
      emit('picking', false)
    }
  }
}
</script>

<template>
  <slot v-if="$slots.default" :pick="selectFile" :picking="picking" />
  <button
    v-else
    hover-class="none"
    :disabled="disabled || picking"
    :aria-busy="picking"
    @click="selectFile"
  >
    {{ label }}
  </button>
</template>
