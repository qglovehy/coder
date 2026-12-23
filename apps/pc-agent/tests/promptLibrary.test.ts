import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DEFAULT_CUSTOM_INSTRUCTIONS } from '@coder/protocol/fullStackPrompt'
import { fullStackPromptV46 } from '@coder/protocol/legacyFullStackPrompt'
import { fullStackPromptId } from '@coder/protocol/promptLibrary'
import { PromptLibrary } from '../src/services/PromptLibrary'

test('智能体库拒绝过期版本，保存后可重启读取并验证默认智能体', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-prompts-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'prompt-library.json')
  const desktop = new PromptLibrary(path)
  const app = new PromptLibrary(path)
  const library = {
    activeId: 'prompt-course',
    categories: [
      { id: fullStackPromptId, name: 'AI全栈', instructions: '默认提示词' },
      { id: 'prompt-course', name: '课程助手', instructions: '按章节整理' },
    ],
  }

  assert.deepEqual(desktop.read(), { revision: 0, library: null })

  assert.equal(desktop.taskInstructions(''), undefined)

  assert.deepEqual(desktop.save({ revision: 0, library }), {
    revision: 1,
    library,
  })

  assert.deepEqual(app.save({ revision: 0, library }), {
    revision: 1,
    library,
    conflict: true,
  })

  assert.throws(
    () =>
      app.save({
        revision: 1,
        library: { ...library, activeId: 'prompt-missing' },
      }),
    new RegExp('默认智能体不存在'),
  )

  assert.deepEqual(new PromptLibrary(path).read(), { revision: 1, library })

  assert.equal(app.taskInstructions(''), '按章节整理')

  assert.equal(app.taskInstructions(fullStackPromptId), '默认提示词')

  assert.equal(app.taskInstructions(undefined), undefined)

  assert.throws(
    () => app.taskInstructions('prompt-deleted'),
    new RegExp('智能体已不可用'),
  )

  assert.equal(
    app.taskInstructions('prompt-deleted', { fallbackToDefault: true }),
    '按章节整理',
  )

  assert.equal(
    app.taskInstructions(fullStackPromptId, { fallbackToDefault: true }),
    '默认提示词',
  )

  assert.throws(
    () => app.taskInstructions(42, { fallbackToDefault: true }),
    new RegExp('智能体选择无效'),
  )
})

test('读取旧库时仅升级未编辑的 AI 全栈提示词', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-prompts-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'prompt-library.json')
  const desktop = new PromptLibrary(path)
  const library = {
    activeId: fullStackPromptId,
    categories: [
      {
        id: fullStackPromptId,
        name: 'AI全栈',
        instructions: fullStackPromptV46,
      },
      { id: 'prompt-copy', name: '副本', instructions: fullStackPromptV46 },
    ],
  }

  writeFileSync(path, JSON.stringify({ revision: 2, library }))

  assert.equal(desktop.taskInstructions(''), DEFAULT_CUSTOM_INSTRUCTIONS)

  assert.equal(desktop.taskInstructions('prompt-copy'), fullStackPromptV46)

  library.categories[0].instructions += '补充'

  desktop.save({ revision: 2, library })

  assert.equal(desktop.taskInstructions(''), library.categories[0].instructions)
})
