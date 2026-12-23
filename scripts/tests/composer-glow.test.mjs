import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium } from 'playwright-core'

test('输入框聚焦和录音时显示流动光圈，失焦和拖放时隐藏', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CODER_TEST_CHROME,
    ...(process.platform === 'win32' && !process.env.CODER_TEST_CHROME
      ? { channel: 'msedge' }
      : {}),
    headless: true,
  })

  t.after(() => browser.close())

  const css = await readFile(
    new URL(
      '../../apps/mobile/src/pages/workspace/omni/omni.css',
      import.meta.url,
    ),
    'utf8',
  )
  const page = await browser.newPage()
  const theme = await readFile(
    new URL('../../apps/mobile/src/styles/theme.css', import.meta.url),
    'utf8',
  )

  await page.setContent(`
    <style>
      ${theme}
      :root { --radius-pill: 999px; --focus-ring: #93b8f4; }
      .composer { position: relative; height: 64px; }
      .single-screen-composer { width: min(540px, 90vw); }
      .composer-editor { grid-area: 1 / 1; }
    </style>
    <div class="omni-workspace">
      <div class="single-screen-composer">
        <div class="composer">
          <div class="composer-glow"><div class="composer-glow-ring"></div></div>
          <div class="composer-editor"><textarea aria-label="输入"></textarea></div>
        </div>
      </div>
    </div>
  `)
  const glowStyles = await page.addStyleTag({ content: css })

  // 使用真实焦点事件切换组件约定的状态类，检查最终 CSS 层叠结果。
  await page.evaluate(() => {
    const editor = document.querySelector('textarea')
    const frame = document.querySelector('.composer')

    editor.addEventListener('focus', () => frame.classList.add('is-focused'))

    editor.addEventListener('blur', () => frame.classList.remove('is-focused'))
  })

  for (const width of [390, 1100]) {
    await page.setViewportSize({ width, height: 500 })

    for (const theme of ['', 'theme-light']) {
      await page.evaluate((name) => (document.body.className = name), theme)

      const glow = page.locator('.composer-glow')
      const editor = page.getByRole('textbox')

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'none',
      )

      await editor.focus()

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'block',
      )

      assert.notEqual(
        await glow.evaluate((el) => getComputedStyle(el).filter),
        'none',
      )

      const orbit = await page.locator('.composer-glow-ring').evaluate((el) => {
        const style = getComputedStyle(el, '::before')

        return { animation: style.animationName, path: style.offsetPath }
      })

      assert.equal(orbit.animation, 'composer-glow-orbit')

      assert.notEqual(orbit.path, 'none')

      await page
        .locator('.composer')
        .evaluate((el) => el.classList.add('composer-dragging'))

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'none',
      )

      await page.locator('.composer').evaluate((el) => {
        el.classList.remove('composer-dragging')

        el.classList.add('composer-speech-active')
      })

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'block',
      )

      await editor.blur()

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'block',
      )

      await page.emulateMedia({ reducedMotion: 'reduce' })

      assert.equal(
        await page
          .locator('.composer-glow-ring')
          .evaluate((el) => getComputedStyle(el, '::before').animationName),
        'none',
      )

      await page.emulateMedia({ reducedMotion: 'no-preference' })

      await page
        .locator('.composer')
        .evaluate((el) => el.classList.remove('composer-speech-active'))

      assert.equal(
        await glow.evaluate((el) => getComputedStyle(el).display),
        'none',
      )
    }
  }

  // 模拟不支持 inset 动画路径的 App WebView，仍使用真实的回退样式。
  await glowStyles.evaluate(
    (element, fallback) => (element.textContent = fallback),
    css.replaceAll(
      '(offset-path: inset(0 round 20px))',
      '(unknown-coder-path: 1)',
    ),
  )
  const frame = page.locator('.composer')
  const ring = page.locator('.composer-glow-ring')
  const renderer = () =>
    ring.evaluate((el) => {
      const style = getComputedStyle(el)

      return {
        color: style.getPropertyValue('--composer-ring-highlight'),
        focus: style.getPropertyValue('--focus-ring'),
        angle: style.getPropertyValue('--composer-glow-angle'),
        animation: style.animationName,
        gradient: style.backgroundImage,
      }
    })

  await page.getByRole('textbox').focus()
  const focused = await renderer()

  assert.equal(focused.animation, 'composer-glow-rotate')

  assert.match(focused.gradient, new RegExp('^conic-gradient\\('))

  await page.waitForFunction(
    (angle) =>
      getComputedStyle(
        document.querySelector('.composer-glow-ring'),
      ).getPropertyValue('--composer-glow-angle') !== angle,
    focused.angle,
  )

  await frame.evaluate((el) => el.classList.add('composer-speech-active'))

  await page.getByRole('textbox').blur()

  const recording = await renderer()

  assert.equal(recording.color.trim(), recording.focus.trim())

  assert.match(recording.gradient, new RegExp('^conic-gradient\\('))

  await page.emulateMedia({ reducedMotion: 'reduce' })

  assert.equal((await renderer()).animation, 'none')
})
