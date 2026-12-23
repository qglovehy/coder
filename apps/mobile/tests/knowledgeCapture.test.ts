import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compactKnowledgeTitle,
  knowledgePersonaSourceTypes,
  knowledgeSourceCategory,
  knowledgeSourceCategoryLabel,
} from '@coder/protocol/personalKnowledge'
import {
  splitCaptureContent,
  splitRichCaptureContent,
  richCaptureTitle,
  richCaptureMediaTitleLine,
  parseBookmark,
  sourceTypeOptions,
} from '../src/pages/workspace/components/knowledge/knowledgeCapture'

test('takes a concise Unicode title and leaves short titles as written', () => {
  assert.equal(compactKnowledgeTitle('短标题。\n下一行正文'), '短标题。')
  const long = compactKnowledgeTitle('😀'.repeat(38) + '\n下一行')

  assert.equal(Array.from(long).length, 36)

  assert.ok(long.endsWith('…'))
})

test('keeps source URLs intact and takes titles from shared text', () => {
  const url = 'https://www.bilibili.com/video/BV123?p=3&t=42'

  for (const share of [
    '【复盘】 ' + url,
    '【复盘】' + url,
    '【复盘】\n' + url,
  ]) {
    assert.deepEqual(parseBookmark(share), {
      link: url,
      title: '复盘',
    })
  }

  assert.equal(parseBookmark('未写完的地址').link, '未写完的地址')
})

test('only offers growth categories to agents advertising support', () => {
  const options = sourceTypeOptions(true).map((item) => item.value)
  const legacy = sourceTypeOptions(false).map((item) => item.value)

  for (const category of ['video', 'experience', 'film']) {
    assert.ok(options.includes(category))

    assert.ok(!legacy.includes(category))
  }

  assert.ok(legacy.includes('journal') && legacy.includes('other'))

  assert.equal(knowledgeSourceCategory('series'), 'film')

  assert.equal(knowledgeSourceCategoryLabel('series'), '影视')

  assert.ok(!options.includes('series'))
})

test('shows persona import categories first when the agent supports them', () => {
  const names = Object.values(knowledgePersonaSourceTypes)
  const current = sourceTypeOptions(true, true).map(({ label }) => label)
  const legacy = sourceTypeOptions(true).map(({ label }) => label)

  assert.deepEqual(current.slice(0, names.length), names)

  assert.ok(names.every((name) => !legacy.includes(name)))

  assert.ok(current.includes('日记与复盘'))
})

test('separates standalone links from notes without converting ordinary text into a URL', () => {
  assert.deepEqual(splitCaptureContent('【沟通练习】 https://b23.tv/test'), {
    link: 'https://b23.tv/test',
    title: '沟通练习',
    text: '',
  })

  assert.equal(
    splitCaptureContent('新计划\nhttps://example.com/goals').text,
    '新计划',
  )

  assert.equal(
    splitCaptureContent('新计划\nhttps://example.com/goals').link,
    'https://example.com/goals',
  )

  assert.equal(splitCaptureContent('目标是写一篇文章').link, '')

  assert.equal(
    splitCaptureContent('保留正文中的 https://example.com 地址').text,
    '保留正文中的 https://example.com 地址',
  )
})

test('extracts auto-linked shares and keeps formatted paragraphs intact', () => {
  const url = 'https://b23.tv/test'
  const link = `[${url}](${url})`
  const body = '## 计划\n\n**第一步**\n\n- 跟进'

  assert.deepEqual(splitRichCaptureContent(`【沟通练习】  \n${link}`), {
    link: url,
    title: '沟通练习',
    text: '',
  })

  assert.deepEqual(splitRichCaptureContent(`${link}\n\n${body}`), {
    link: url,
    title: undefined,
    text: body,
  })

  for (const text of [
    `- ${link}`,
    `> ${link}`,
    `[原文](${url})`,
    '```text\n' + url + '\n```',
  ]) {
    assert.equal(splitRichCaptureContent(text).link, '')

    assert.equal(splitRichCaptureContent(text).text, text)
  }
})

test('suggests a visible title and keeps formatted first blocks in the body', () => {
  assert.equal(richCaptureTitle('## **计划**\n\n正文'), '计划')

  assert.equal(richCaptureTitle('<u>计划</u>\n\n正文'), '计划')

  assert.equal(richCaptureMediaTitleLine('作品名\n\n**心得**'), '作品名')

  assert.equal(richCaptureMediaTitleLine('**心得**\n\n正文'), '')

  assert.equal(richCaptureMediaTitleLine('## 心得\n\n正文'), '')
})
