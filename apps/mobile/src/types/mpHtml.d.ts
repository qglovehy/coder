declare module 'mp-html/dist/uni-app/components/mp-html/mp-html.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<{
    content?: string
    tagStyle?: Record<string, string>
    copyLink?: boolean
    previewImg?: boolean
    setTitle?: boolean
    scrollTable?: boolean
    selectable?: boolean
    onLinktap?: (attributes: {
      href?: string
      'data-link-target'?: string
    }) => void
  }>

  export default component
}
