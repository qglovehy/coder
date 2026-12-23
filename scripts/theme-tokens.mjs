import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { format, resolveConfig } from 'prettier'

const sourceDirectory = 'apps/mobile/src'
const pluginUiDirectory = 'packages/plugin-ui/src'
const palettePath = join(sourceDirectory, 'styles/theme-palette.json')
const palette = JSON.parse(readFileSync(palettePath, 'utf8'))
const checking = process.argv.includes('--check')
const problems = []

/** 验证两套主题的变量一致且别名不存在缺失或循环。
 * @param themes 颜色源文件的全部主题。
 */
function validatePalette(themes) {
  const keys = Object.keys(themes.dark).sort()

  for (const name of ['dark', 'light']) {
    if (
      JSON.stringify(Object.keys(themes[name]).sort()) !== JSON.stringify(keys)
    ) {
      throw new Error(name + ' 主题变量不完整')
    }

    for (const key of keys) {
      const seen = new Set()
      let current = key

      while (current) {
        if (seen.has(current) || typeof themes[name][current] !== 'string') {
          throw new Error(name + ' 主题变量缺失或循环：' + key)
        }

        seen.add(current)

        current = new RegExp('^var\\((--[\\w-]+)\\)$').exec(
          themes[name][current],
        )?.[1]
      }
    }
  }
}

/** 扫描界面源码，静态图片及原生启动配置不属于 CSS 变量。
 * @param directory 当前扫描的源码目录。
 */
function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) {
      return entry.name === 'static' ? [] : collect(path)
    }

    return new RegExp('\\.(vue|ts|css|scss|uts)$').test(path) ? [path] : []
  })
}

validatePalette(palette)
const standaloneThemes = [
  ['scripts/installer/installer.css', palette.installer, 'light', 'attribute'],
  ['docker/setup.css', palette.docker, 'dark', 'attribute'],
]
const shapeCss = readFileSync(
  join(sourceDirectory, 'styles/theme-shape.css'),
  'utf8',
)
const generatedVariables = new RegExp(
  '\\/\\* theme-variables:start \\*\\/[\\s\\S]*?\\/\\* theme-variables:end \\*\\/',
)

// 原生启动配置不能引用 CSS 变量，固定暗色启动背景也从同一源文件同步。
const manifestPath = join(sourceDirectory, 'manifest.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const app = manifest['app-plus']
const coldBackground = palette.dark['--surface-canvas']
const coldColors = [
  [app, 'background'],
  [app.statusbar, 'background'],
  [app.safearea, 'background'],
  [app.safearea, 'backgroundDark'],
  [app.distribute.splashscreen.android12, 'background'],
  [app.distribute.splashscreen, 'androidNavigationBarColor'],
]
let nativeChanged = false

for (const [parent, key] of coldColors) {
  if (parent[key] !== coldBackground) {
    if (checking) {
      problems.push(manifestPath + ' 原生启动背景未同步：' + key)
    } else {
      parent[key] = coldBackground

      nativeChanged = true
    }
  }
}

if (nativeChanged) {
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
}

const htmlPath = 'apps/mobile/index.html'
const html = readFileSync(htmlPath, 'utf8').replaceAll('\r\n', '\n')
const startupTheme = await format(
  `<style id="startup-theme">
${shapeCss}
:root {
  --startup-background: ${coldBackground};
  --startup-text: ${palette.dark['--neutral-e8']};
  --startup-muted: ${palette.dark['--neutral-88']};
}
:root[data-theme='light'] {
  --startup-background: ${palette.light['--surface-canvas']};
  --startup-text: ${palette.light['--neutral-e8']};
  --startup-muted: ${palette.light['--neutral-88']};
}
</style>`,
  { ...(await resolveConfig(htmlPath)), parser: 'html' },
)
const expectedHtml = html
  .replace(
    new RegExp('(<meta name="theme-color" content=")[^"]+("\\s*\\/>)'),
    '$1' + coldBackground + '$2',
  )
  .replace(
    new RegExp(' {4}<style id="startup-theme">[\\s\\S]*?<\\/style>\\n'),
    startupTheme
      .trimEnd()
      .split('\n')
      .map((line) => (line ? '    ' + line : ''))
      .join('\n') + '\n',
  )

if (new RegExp('\\bborder-radius\\s*:\\s*\\d', 'i').test(html)) {
  problems.push(htmlPath + ' 存在硬编码圆角，请使用主题变量')
}

if (checking && html !== expectedHtml) {
  problems.push(htmlPath + ' 浏览器初始背景未同步')
} else if (!checking && html !== expectedHtml) {
  writeFileSync(htmlPath, expectedHtml, 'utf8')
}

// 这些平台枚举是原生配置约束，不是界面中的字面颜色。
for (const target of ['app-plus', 'h5', 'mp-weixin']) {
  if (
    !manifest[target].darkmode ||
    manifest[target].themeLocation !== 'theme.json'
  ) {
    problems.push(manifestPath + ' 缺少 ' + target + ' 的主题配置')
  }
}

if (
  app.distribute.android.defaultNightMode !== 'auto' ||
  app.distribute.ios.UIUserInterfaceStyle
) {
  problems.push(manifestPath + ' 不能强制系统使用固定主题')
}

const pageStyle = JSON.parse(
  readFileSync(join(sourceDirectory, 'pages.json'), 'utf8'),
).globalStyle

for (const key of [
  'backgroundColor',
  'backgroundColorContent',
  'navigationBarBackgroundColor',
  'navigationBarTextStyle',
]) {
  if (
    pageStyle[key] !==
    '@' + (key === 'backgroundColorContent' ? 'backgroundColor' : key)
  ) {
    problems.push('pages.json 必须通过 theme.json 引用 ' + key)
  }
}

const declarations = (name, themes = palette) =>
  Object.entries(themes[name])
    .map(([key, value]) => `  ${key}: ${value};`)
    .join('\n')
const generatedCss = `/* 由 npm run theme:sync 生成；颜色只修改 theme-palette.json。 */
:root, page, .theme-dark {\n${declarations('dark')}\n}
:root[data-theme='light'], :root[data-theme='light'] body, .theme-light {\n${declarations('light')}\n}
`
const nativeThemes = Object.fromEntries(
  ['dark', 'light'].map((name) => [
    name,
    {
      backgroundColor: palette[name]['--surface-canvas'],
      navigationBarBackgroundColor: palette[name]['--surface-canvas'],
      navigationBarTextStyle: name === 'dark' ? 'white' : 'black',
      backgroundTextStyle: name === 'dark' ? 'light' : 'dark',
    },
  ]),
)

for (const [path, content, parser] of [
  [join(sourceDirectory, 'styles/theme.css'), generatedCss, 'css'],
  [join(sourceDirectory, 'theme.json'), JSON.stringify(nativeThemes), 'json'],
]) {
  const expected = await format(content, {
    ...(await resolveConfig(path)),
    parser,
  })

  if (checking) {
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== expected) {
      problems.push(path + ' 未同步，请执行 npm run theme:sync')
    }
  } else {
    writeFileSync(path, expected, 'utf8')
  }
}

for (const [path, themes, initial, selection] of standaloneThemes) {
  validatePalette(themes)
  const alternate = initial === 'dark' ? 'light' : 'dark'
  const alternateTheme =
    selection === 'system'
      ? `@media (prefers-color-scheme: ${alternate}) {
  :root { ${declarations(alternate, themes)} }
}`
      : `:root[data-theme='${alternate}'] { ${declarations(alternate, themes)} }`
  const generated = await format(
    `${shapeCss}
:root { ${declarations(initial, themes)} }
${alternateTheme}
`,
    { ...(await resolveConfig(path)), parser: 'css' },
  )
  const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

  if (!generatedVariables.test(source)) {
    throw new Error(path + ' 缺少主题变量同步标记')
  }
  const expected = source.replace(
    generatedVariables,
    '/* theme-variables:start */\n' + generated + '/* theme-variables:end */',
  )

  if (checking && source !== expected) {
    problems.push(path + ' 未同步，请执行 npm run theme:sync')
  } else if (!checking && source !== expected) {
    writeFileSync(path, expected, 'utf8')
  }
}

if (checking) {
  const files = [
    ...collect(sourceDirectory),
    ...collect(pluginUiDirectory),
    ...collect('packages/mixed-answer/vue'),
    ...standaloneThemes.map(([path]) => path),
  ].filter(
    (path) =>
      !path.endsWith('styles\\theme.css') && !path.endsWith('styles/theme.css'),
  )
  const sources = files.map((path) => ({
    path,
    content: readFileSync(path, 'utf8'),
  }))
  const declared = new Set([
    ...Object.keys(palette.dark),
    ...sources.flatMap(({ content }) =>
      [
        ...content.matchAll(new RegExp('[\'"]?(--[\\w-]+)[\'"]?\\s*:', 'g')),
      ].map((match) => match[1]),
    ),
  ])

  for (const { path, content } of sources) {
    const uncommented = content
      .replace(generatedVariables, '')
      .replace(new RegExp('\\/\\*[\\s\\S]*?\\*\\/', 'g'), '')

    if (
      new RegExp(
        '#[\\da-f]{3,8}\\b|\\b(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\\s*\\(',
        'i',
      ).test(uncommented) ||
      new RegExp(
        '(?:color|background|border(?:-[\\w-]+)?|fill|stroke|shadow)\\s*[:=][^;\\n{}]*(?<![\\w-])(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|pink)(?![\\w-])',
        'i',
      ).test(uncommented)
    ) {
      problems.push(path + ' 存在硬编码颜色，请使用主题变量')
    }

    if (
      new RegExp(
        '\\bborder(?:-[\\w-]+)?-radius\\s*:\\s*(?:\\d|\\.\\d)',
        'i',
      ).test(uncommented)
    ) {
      problems.push(path + ' 存在硬编码圆角，请使用主题变量')
    }

    for (const [, key] of uncommented.matchAll(
      new RegExp('var\\(\\s*(--[\\w-]+)', 'g'),
    )) {
      if (!declared.has(key)) {
        problems.push(path + ' 使用未定义变量 ' + key)
      }
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'))

  process.exitCode = 1
} else {
  console.log(
    checking ? '主题颜色、圆角及生成文件校验通过' : '主题 CSS 与原生配置已同步',
  )
}
