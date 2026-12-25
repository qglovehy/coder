<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { copyBrowserImage } from '@/services/browserClipboard'
import { message } from '@/services/message'

const visible = ref(false)
const position = ref({ left: '', top: '' })
const button = ref<HTMLButtonElement>()
let source = ''

useOutsideDismiss(visible, '.image-copy-menu')

/** Open the clipboard action next to the clicked image.
 * @param event Browser context-menu event.
 * @param image Current original image source.
 */
async function open(event: MouseEvent, image: string) {
  if (!image) {
    return
  }

  event.preventDefault()

  event.stopPropagation()

  source = image

  position.value = {
    left: Math.max(4, Math.min(event.clientX, window.innerWidth - 124)) + 'px',
    top: Math.max(4, Math.min(event.clientY, window.innerHeight - 48)) + 'px',
  }

  visible.value = true

  await nextTick()

  button.value?.focus({ preventScroll: true })
}

/** Copy the image selected when the menu was opened. */
async function copy() {
  visible.value = false

  try {
    await copyBrowserImage(source)

    message.success('图片已复制')
  } catch {
    message.error('图片复制失败，请重试')
  }
}

defineExpose({ open })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="image-copy-menu"
      :style="position"
      @click.stop
      @contextmenu.prevent
    >
      <button ref="button" type="button" @click="copy">复制图片</button>
    </div>
  </Teleport>
</template>

<style scoped>
.image-copy-menu {
  position: fixed;
  z-index: 10001;
  padding: 4px;
  width: 112px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-8);
  background: var(--surface-panel);
  color: var(--neutral-e8);
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
}
.image-copy-menu button {
  display: block;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--radius-6);
  background: transparent;
  color: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.image-copy-menu button:hover,
.image-copy-menu button:focus-visible {
  background: var(--surface-raised);
}
</style>
