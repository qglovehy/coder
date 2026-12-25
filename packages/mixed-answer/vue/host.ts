import { h, inject, type Component, type InjectionKey } from 'vue'
import type { MixedAnswer } from '../src/mixedAnswer'
import { mixedBlockMarkdown } from '../src/mixedAnswerMarkdown'

type Control =
  | 'AppCarousel'
  | 'AttachmentPreview'
  | 'MarkdownContent'
  | 'MixedAnswerGraphic'
  | 'AppList'
  | 'AppNotice'
  | 'AppProgress'
  | 'CollapsePanel'
  | 'AppIcon'
  | 'AppScrollView'
export type MixedHost = Record<Control, Component> & {
  mixedAnswerForDisplay: (answer: MixedAnswer) => MixedAnswer
  imageContextMenu?: (event: MouseEvent, source: string) => void
}
export const mixedHost: InjectionKey<Partial<MixedHost>> =
  Symbol('mixed-answer-host')

// Hosts may supply native previews, rich Markdown and interactive charts.
// The default never interprets raw HTML or opens files.
const defaults: MixedHost = {
  mixedAnswerForDisplay: (answer) => answer,
  MarkdownContent: ({ source }) =>
    h('text', { style: 'white-space:pre-wrap' }, source),
  MixedAnswerGraphic: ({ block }) =>
    h('text', { style: 'white-space:pre-wrap' }, mixedBlockMarkdown(block)),
  AppIcon: () => null,
  AppScrollView: (_, { slots }) =>
    h('view', { style: 'display:block;overflow:auto' }, slots.default?.()),
  AppNotice: ({ title }, { slots }) =>
    h('view', [h('text', title + ' '), slots.default?.()]),
  AppProgress: ({ label, value, total, unit }) =>
    h('text', label + ' ' + value + '/' + total + ' ' + (unit || '')),
  CollapsePanel: ({ title }, { slots }) =>
    h('view', [h('text', title + ' '), slots.default?.()]),
  AppList: ({ items, ordered, start }, { slots }) =>
    h(
      'view',
      items.map((item: string, index: number) =>
        h('view', { style: 'display:block' }, [
          ordered ? start + index + '. ' : '• ',
          slots.default?.({ item }),
        ]),
      ),
    ),
  AppCarousel: (props, { slots }) =>
    h(
      'view',
      (props.slideKeys ?? props['slide-keys']).map((_: string, index: number) =>
        h('view', [slots.default?.({ index }), slots.caption?.({ index })]),
      ),
    ),
  AttachmentPreview: ({ source, onClose }) =>
    h('image', { src: source, mode: 'widthFix', onClick: onClose }),
}

/** Resolve the controls for this renderer subtree without global state. */
export function useMixedHost(): MixedHost {
  return { ...defaults, ...inject(mixedHost, {}) }
}
