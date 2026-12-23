import assert from 'node:assert/strict'
import test from 'node:test'
import { popoverLayout } from '../src/services/popoverLayout'

test('文件变更弹层居中贴近按钮，列表再长也从顶栏下方开始', () => {
  for (const [width, height, buttonTop] of [
    [390, 680, 415],
    [720, 900, 370],
    [1100, 410, 145],
  ]) {
    const headerBottom = 94
    const style = popoverLayout(
      {
        left: width / 2 - 60,
        right: width / 2 + 60,
        top: buttonTop,
        bottom: buttonTop + 30,
      },
      { width, height },
      320,
      'above',
      360,
      'fixed',
      8,
      { centered: true, top: headerBottom },
    )
    const panelHeight = parseFloat(style.maxHeight)
    const panelTop =
      parseFloat(style.top) -
      (style.transform === 'translateY(-100%)' ? panelHeight : 0)

    assert.equal(
      parseFloat(style.left) + parseFloat(style.width) / 2,
      width / 2,
    )

    assert.ok(panelTop >= headerBottom)

    assert.ok(panelTop + panelHeight <= height - 12)
  }
})

test('右侧菜单贴近按钮，窄屏和底部边缘回退后不超出窗口', () => {
  const desktop = popoverLayout(
    { left: 230, right: 258, top: 120, bottom: 150 },
    { width: 1280, height: 800 },
    180,
    'right',
    214,
  )

  assert.equal(desktop.left, '266px')

  assert.equal(desktop.top, '120px')

  for (const width of [200, 320, 390, 1280]) {
    const result = popoverLayout(
      { left: width - 44, right: width - 16, top: 180, bottom: 210 },
      { width, height: 220 },
      200,
      'right',
      214,
    )

    assert.ok(parseFloat(result.left) >= 12)

    assert.ok(parseFloat(result.left) + parseFloat(result.width) <= width - 12)

    assert.ok(parseFloat(result.top) + parseFloat(result.maxHeight) <= 208)
  }
})

test('接入菜单允许 520px 高度，矮屏和软键盘场景仍限制在可见区域内', () => {
  for (const height of [220, 400, 900]) {
    const style = popoverLayout(
      { left: 12, top: 8, bottom: 40 },
      { width: 360, height },
      280,
      'below',
      520,
      'fixed',
      0,
    )

    assert.equal(parseFloat(style.maxHeight), Math.min(520, height - 52))

    assert.ok(
      parseFloat(style.top) + parseFloat(style.maxHeight) <= height - 12,
    )
  }
})

test('各折叠形态、横屏与键盘高度下，左右边缘和上下触发器的弹层均留在视口内', () => {
  for (const width of [320, 360, 412, 699, 700, 900, 1100, 1440]) {
    for (const height of [180, 320, 720, 900]) {
      for (const anchor of [
        { left: 0, top: 16, bottom: 48 },
        { left: width - 32, top: height - 48, bottom: height - 16 },
        { left: width / 2, top: height / 2, bottom: height / 2 + 32 },
      ]) {
        for (const placement of ['above', 'below'] as const) {
          const style = popoverLayout(anchor, { width, height }, 420, placement)
          const left = parseFloat(style.left)
          const panelWidth = parseFloat(style.width)
          const panelHeight = parseFloat(style.maxHeight)
          const top =
            parseFloat(style.top) -
            (style.transform === 'translateY(-100%)' ? panelHeight : 0)

          assert.ok(left >= 12 && left + panelWidth <= width - 12)

          assert.ok(top >= 12 && top + panelHeight <= height - 12)
        }
      }
    }
  }
})

test('输入框靠左时上下文弹层不会倒推到视口外，底部空间不足会向上展开', () => {
  const style = popoverLayout(
    { left: 48, top: 680, bottom: 712 },
    { width: 360, height: 740 },
    250,
    'below',
  )

  assert.equal(style.left, '48px')

  assert.equal(style.top, '672px')

  assert.equal(style.bottom, 'auto')

  assert.equal(style.transform, 'translateY(-100%)')
})

test('上方面板与按钮保持 8px 间距，不随可见视口和 CSS 定位视口的高度差偏移', () => {
  const anchor = { left: 512, top: 222, bottom: 252 }

  for (const visibleHeight of [280, 370, 600]) {
    const style = popoverLayout(
      anchor,
      { width: 771, height: visibleHeight },
      240,
      'above',
      320,
    )

    assert.equal(style.bottom, 'auto')

    assert.equal(style.transform, 'translateY(-100%)')

    // 向上平移自身高度后，top 坐标就是面板底边，无需依赖固定定位视口高度。
    assert.equal(anchor.top - parseFloat(style.top), 8)
  }
})

test('模型面板相对按钮容器定位，上下间距不依赖打开时的窗口坐标', () => {
  for (const top of [180, 558, 648]) {
    const style = popoverLayout(
      { left: 887, top, bottom: top + 30 },
      { width: 1128, height: 800 },
      240,
      'above',
      320,
      'absolute',
    )

    assert.equal(style.position, 'absolute')

    assert.equal(style.top, 'auto')

    assert.equal(style.bottom, 'calc(100% + 8px)')

    assert.equal(style.transform, 'none')

    assert.equal(style.left, '-11px')
  }
})

test('相对定位保留窄屏边界约束，上方空间不足时改为贴着按钮下方展开', () => {
  const style = popoverLayout(
    { left: 300, top: 16, bottom: 46 },
    { width: 360, height: 740 },
    240,
    'above',
    320,
    'absolute',
  )

  assert.equal(style.left, '-192px')

  assert.equal(style.top, 'calc(100% + 8px)')

  assert.equal(style.bottom, 'auto')

  assert.equal(style.transform, 'none')
})

test('gap 为 0 时弹层紧贴触发器，下方与上方均无额外间距', () => {
  const below = popoverLayout(
    { left: 16, top: 40, bottom: 72 },
    { width: 360, height: 740 },
    280,
    'below',
    360,
    'fixed',
    0,
  )

  assert.equal(parseFloat(below.top), 72)

  assert.equal(below.transform, 'none')

  const above = popoverLayout(
    { left: 16, top: 600, bottom: 632 },
    { width: 360, height: 740 },
    280,
    'above',
    360,
    'fixed',
    0,
  )

  assert.equal(parseFloat(above.top), 600)

  assert.equal(above.transform, 'translateY(-100%)')

  const absoluteBelow = popoverLayout(
    { left: 16, top: 40, bottom: 72 },
    { width: 360, height: 740 },
    280,
    'below',
    360,
    'absolute',
    0,
  )

  assert.equal(absoluteBelow.top, 'calc(100% + 0px)')
})
