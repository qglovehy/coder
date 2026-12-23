import { init, use, type EChartsType } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import {
  BarChart,
  GraphChart,
  LineChart,
  PieChart,
  ScatterChart,
} from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { flowPoints, type Graphic } from './graphicLayout'

use([
  BarChart,
  GraphChart,
  LineChart,
  PieChart,
  ScatterChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
])

const nativeGraphics = new Map<HTMLElement, () => void>()
let removalObserver: MutationObserver | undefined

type GraphicPalette = {
  color: string
  accent: string
  surface: string
  success: string
  warning: string
  danger: string
}

/** Build chart options using only validated fields, with plain text tooltips.
 * @param graphic Chart data or graph relations.
 * @param palette Current theme colors.
 * @param width Container width in CSS pixels.
 */
function optionsFor(
  graphic: Graphic,
  palette: GraphicPalette,
  width: number,
): EChartsOption {
  const { color, accent, surface, success, warning, danger } = palette

  if (graphic.type === 'flowchart') {
    const inverse = new Set(
      graphic.edges.map(({ from, to }) => JSON.stringify([to, from])),
    )
    const nodes = flowPoints(graphic)
    const columns = Math.max(
      ...nodes.map(({ x }) => (Math.abs(x) * 2) / 148 + 1),
    )
    const symbolWidth = Math.min(220, Math.max(32, (width - 44) / columns - 10))
    const borderWidth = symbolWidth / 2 + 14
    const hasFeedback = graphic.edges.some(({ feedback }) => feedback)
    const tones = { info: accent, success, warning, danger }

    return {
      animation: false,
      tooltip: { renderMode: 'richText', triggerOn: 'click' },
      series: [
        {
          type: 'graph',
          layout: 'none',
          roam: true,
          scaleLimit: { min: 0.5, max: 4 },
          left: borderWidth,
          right: borderWidth + (hasFeedback ? 20 : 0),
          top: 34,
          bottom: 34,
          data: nodes.map(({ tone, ...node }) => ({
            ...node,
            itemStyle: { borderColor: tone ? tones[tone] : accent },
          })),
          links: graphic.edges.map(({ from, to, label, feedback }) => ({
            source: from,
            target: to,
            label: {
              show: !!label || !!feedback,
              formatter: () => label ?? '返回',
            },
            lineStyle: {
              curveness: feedback
                ? -0.32
                : inverse.has(JSON.stringify([from, to]))
                  ? 0.23
                  : 0,
              ...(feedback
                ? { type: 'dashed' as const, color: warning, width: 1.5 }
                : {}),
            },
          })),
          symbol: 'roundRect',
          symbolSize: [symbolWidth, 50],
          edgeSymbol: ['none', 'arrow'],
          itemStyle: {
            color: surface,
            borderColor: accent,
            borderWidth: 1,
          },
          lineStyle: { color, opacity: 0.7 },
          label: {
            show: true,
            color,
            width: symbolWidth - 10,
            overflow: 'truncate',
            lineHeight: 17,
          },
          edgeLabel: {
            color,
            backgroundColor: surface,
            padding: 2,
          },
        },
      ],
    }
  }

  const legend = {
    type: 'scroll' as const,
    top: 4,
    left: 12,
    right: 12,
    itemGap: 12,
    pageTextStyle: { color },
    textStyle: { color, width: 112, overflow: 'truncate' as const },
  }

  if (graphic.kind === 'pie') {
    const { name, values } = graphic.series[0]

    return {
      animation: false,
      textStyle: { color },
      legend,
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        valueFormatter: (value) =>
          typeof value === 'number' ? value + ' ' + graphic.unit : '—',
      },
      series: [
        {
          type: 'pie',
          name,
          radius: ['30%', '66%'],
          center: ['50%', '55%'],
          label: { show: false },
          data: graphic.labels.flatMap((label, index) =>
            values[index] === null
              ? []
              : [{ name: label, value: values[index] }],
          ),
        },
      ],
    }
  }

  if (graphic.kind === 'scatter') {
    return {
      animation: false,
      textStyle: { color },
      grid: { top: 62, bottom: 26, left: 16, right: 20, containLabel: true },
      legend,
      tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
      xAxis: {
        type: 'value',
        name: graphic.xLabel,
        nameLocation: 'middle',
        nameGap: 34,
        nameTruncate: { maxWidth: 180 },
        axisLine: { onZero: false },
        axisLabel: { color, hideOverlap: true },
        scale: true,
      },
      yAxis: {
        type: 'value',
        name: graphic.yLabel,
        nameTruncate: { maxWidth: 112 },
        axisLabel: { color, hideOverlap: true },
        scale: true,
      },
      series: graphic.series.map(({ name, points }) => ({
        type: 'scatter',
        name,
        data: points,
      })),
    }
  }

  const zoom = graphic.labels.length > 8
  const kind = graphic.kind

  return {
    animation: false,
    textStyle: { color },
    grid: {
      top: 62,
      bottom: zoom ? 37 : 10,
      left: 12,
      right: 18,
      containLabel: true,
    },
    legend,
    tooltip: {
      trigger: 'axis',
      triggerOn: 'mousemove|click|mousewheel',
      renderMode: 'richText',
      confine: true,
      valueFormatter: (value) =>
        typeof value === 'number' ? value + ' ' + graphic.unit : '—',
    },
    dataZoom: zoom
      ? [
          {
            type: 'slider',
            startValue: 0,
            endValue: 7,
            height: 16,
            bottom: 5,
            showDetail: false,
          },
        ]
      : [],
    xAxis: {
      type: 'category',
      data: graphic.labels,
      axisLine: { onZero: false },
      axisTick: { alignWithLabel: true },
      axisLabel: {
        color,
        margin: 10,
        width: 66,
        overflow: 'truncate',
        hideOverlap: true,
      },
    },
    yAxis: {
      type: 'value',
      name: graphic.unit,
      nameTruncate: { maxWidth: 112 },
      axisLabel: { color },
    },
    series:
      kind === 'combo'
        ? graphic.series.map(({ kind: seriesKind, name, values }) => ({
            type: seriesKind,
            name,
            data: values,
          }))
        : graphic.series.map(({ name, values }) => ({
            type: kind,
            name,
            data: values,
          })),
  }
}

/** Mount ECharts in the current web view and clean up when the host is replaced.
 * @param element Actual chart container.
 * @param request Serialized validated graph and theme.
 * @param native Whether the renderjs host requires DOM-based removal cleanup.
 * @param onError Report a deferred ECharts initialization failure.
 */
export function mountMixedGraphic(
  element: HTMLElement,
  request: string,
  native = false,
  onError?: () => void,
) {
  const { graphic, ...palette } = JSON.parse(request) as {
    graphic: Graphic
  } & GraphicPalette
  let chart: EChartsType | undefined
  let observer: ResizeObserver | undefined
  let frame = 0
  let disposed = false
  let lastWidth = 0
  const dispose = () => {
    if (disposed) {
      return
    }

    disposed = true

    nativeGraphics.delete(element)

    if (!nativeGraphics.size) {
      removalObserver?.disconnect()

      removalObserver = undefined
    }

    observer?.disconnect()

    window.cancelAnimationFrame(frame)

    window.removeEventListener('resize', resize)

    chart?.dispose()
  }
  const resize = () => {
    if (disposed || !element.clientWidth || !element.clientHeight) {
      return
    }

    try {
      if (chart) {
        chart.resize()

        if (graphic.type === 'flowchart' && lastWidth !== element.clientWidth) {
          chart.setOption(optionsFor(graphic, palette, element.clientWidth))
        }
      } else {
        chart = init(element)

        chart.setOption(optionsFor(graphic, palette, element.clientWidth))
      }

      lastWidth = element.clientWidth
    } catch (cause) {
      dispose()

      if (onError) {
        onError()
      } else {
        throw cause
      }
    }
  }

  try {
    if (!element?.nodeType) {
      throw new Error('图表容器不可用')
    }

    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(resize)

      observer.observe(element)
    } else {
      window.addEventListener('resize', resize)
    }

    if (native && typeof MutationObserver === 'function') {
      nativeGraphics.set(element, dispose)

      if (!removalObserver) {
        removalObserver = new MutationObserver(() => {
          for (const [host, release] of nativeGraphics) {
            if (!host.isConnected) {
              release()
            }
          }
        })

        removalObserver.observe(document.body, {
          childList: true,
          subtree: true,
        })
      }
    }

    frame = window.requestAnimationFrame(resize)

    return dispose
  } catch (cause) {
    dispose()

    throw cause
  }
}
