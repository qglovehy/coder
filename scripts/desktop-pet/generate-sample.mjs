import { writeFile } from 'node:fs/promises'
import { Resvg } from '@resvg/resvg-js'
import archiver from 'archiver'

const frames = [
  ['idle/01.png', 'M 46 60 h 1 M 81 60 h 1', '#a5f3fc'],
  ['idle/02.png', 'M 42 62 q 4 4 8 0 M 78 62 q 4 4 8 0', '#a5f3fc'],
  ['working/01.png', 'M 45 58 h 1 M 80 58 h 1', '#fcd34d'],
  ['working/02.png', 'M 49 58 h 1 M 84 58 h 1', '#fbbf24'],
  ['waiting.png', 'M 44 60 h 5 M 79 60 h 5', '#c4b5fd'],
  ['happy.png', 'M 42 62 q 4 -5 8 0 M 78 62 q 4 -5 8 0', '#bbf7d0'],
  ['sad.png', 'M 43 63 l 7 -4 M 78 59 l 7 4', '#93c5fd'],
  ['tired.png', 'M 42 62 h 9 M 77 62 h 9', '#fdba74'],
  ['resting.png', 'M 42 61 q 4 4 8 0 M 78 61 q 4 4 8 0', '#b4c4da'],
  ['swimming.png', 'M 46 59 h 1 M 81 59 h 1', '#5eead4'],
  ['angry.png', 'M 42 54 l 8 6 M 78 60 l 8 -6', '#fca5a5'],
  [
    'offline.png',
    'M 43 57 l 6 6 m 0 -6 l -6 6 M 79 57 l 6 6 m 0 -6 l -6 6',
    '#9daec5',
  ],
]

/** 绘制桌宠导入样例中的原创机器人。
 * @param eyes 当前表情的眼睛轮廓。
 * @param light 当前状态的屏幕和胸灯颜色。
 */
function robotFrame(eyes, light) {
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
    <ellipse cx="64" cy="112" rx="42" ry="7" fill="#142450" opacity=".2"/>
    <path d="M64 34V20" stroke="#3761a5" stroke-width="6" stroke-linecap="round"/>
    <circle cx="64" cy="17" r="6" fill="${light}" stroke="#3761a5" stroke-width="3"/>
    <rect x="18" y="44" width="92" height="40" rx="16" fill="#3761a5"/>
    <rect x="39" y="75" width="50" height="34" rx="13" fill="#548be4"/>
    <rect x="24" y="32" width="80" height="56" rx="18" fill="#80b4ff"/>
    <rect x="33" y="43" width="62" height="34" rx="11" fill="#17264a"/>
    <path d="${eyes}" fill="none" stroke="${light}" stroke-width="5" stroke-linecap="round"/>
    <circle cx="64" cy="98" r="4" fill="${light}"/>
  </svg>`

  return new Resvg(drawing).render().asPng()
}

const archive = archiver('zip', { store: true })
const date = new Date('2026-01-01T00:00:00Z')
const output = new Response(archive).arrayBuffer()

archive.append('{"fps":4}\n', { name: 'manifest.json', date })

for (const [name, eyes, light] of frames) {
  archive.append(robotFrame(eyes, light), { name, date })
}

const [bytes] = await Promise.all([output, archive.finalize()])

await writeFile(new URL('./xiaoma.zip', import.meta.url), Buffer.from(bytes))
