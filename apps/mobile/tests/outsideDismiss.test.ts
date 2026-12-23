import assert from 'node:assert/strict'
import test from 'node:test'
import { h, ref } from 'vue'
import { useOutsideDismiss } from '../src/composables/useOutsideDismiss'
import { node, renderer } from './helpers/componentRenderer'

test('one outside pointer closes all registered popovers', (context) => {
  const listeners = new Map<string, EventListener>()
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')

  class Element {
    /** 模拟点击目标不属于任何浮层。 */
    closest() {
      return null
    }
  }

  Object.defineProperty(globalThis, 'Element', {
    configurable: true,
    value: Element,
  })

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    },
  })

  context.after(() => {
    for (const [key, descriptor] of [
      ['document', originalDocument],
      ['Element', originalElement],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })

  const first = ref(true)
  const second = ref(true)
  const app = renderer().createApp({
    setup: () => {
      useOutsideDismiss(first, '.first')

      useOutsideDismiss(second, '.second')

      return () => h('view')
    },
  })

  app.mount(node('root'))

  try {
    listeners.get('pointerdown')!({ target: new Element() } as unknown as Event)

    assert.equal(first.value, false)

    assert.equal(second.value, false)
  } finally {
    app.unmount()
  }

  assert.equal(listeners.size, 0)
})
