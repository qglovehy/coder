import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { assertAcpDirectories } from '../src/acp/directories'

const root = join(tmpdir(), 'acp-directories-test')

test('代理目录必须是绝对路径', () => {
  assert.throws(
    () => assertAcpDirectories('data', join(root, 'cli'), []),
    new RegExp('绝对路径'),
  )

  assert.throws(
    () => assertAcpDirectories(join(root, 'data'), 'cli', []),
    new RegExp('绝对路径'),
  )
})

test('代理数据与 CLI 目录不能相同或互相嵌套', () => {
  const data = join(root, 'data')
  const cli = join(root, 'cli')

  assert.throws(
    () => assertAcpDirectories(data, data, []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(join(data, 'inner'), data, []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(data, join(data, 'cli'), []),
    new RegExp('独立且不能嵌套'),
  )

  assert.doesNotThrow(() =>
    assertAcpDirectories(data, cli, [join(root, 'old')]),
  )
})

test('代理目录不能与已有账号目录重叠', () => {
  const data = join(root, 'data')
  const cli = join(root, 'cli')
  const existing = join(root, 'existing')

  assert.throws(
    () => assertAcpDirectories(data, cli, [existing, data]),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(data, cli, [join(cli, 'parent', '..', 'cli')]),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(join(existing, 'data'), cli, [existing]),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(data, join(existing, 'cli'), [existing]),
    new RegExp('独立且不能嵌套'),
  )

  if (process.platform === 'win32') {
    assert.throws(
      () =>
        assertAcpDirectories(join(root, 'CaseData'), cli, [
          join(root, 'casedata'),
        ]),
      new RegExp('独立且不能嵌套'),
    )
  }
})

test('根目录与其后代在两个方向上均视为嵌套', () => {
  const volumeRoot = parse(root).root
  const child = join(root, 'child')
  const sibling = join(root, 'sibling')

  assert.throws(
    () => assertAcpDirectories(volumeRoot, child, []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(child, volumeRoot, []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(child, sibling, [volumeRoot]),
    new RegExp('独立且不能嵌套'),
  )
})

test('名称前缀相同的同级目录不视为嵌套', () => {
  assert.doesNotThrow(() =>
    assertAcpDirectories(join(root, 'data'), join(root, 'data-cli'), [
      join(root, 'data-old'),
    ]),
  )
})

test('真实目录及链接下尚不存在的后代不能绕过目录隔离', (context) => {
  const testRoot = mkdtempSync(join(tmpdir(), 'acp-directory-links-'))

  context.after(() => {
    rmSync(testRoot, { recursive: true, force: true })
  })

  const target = join(testRoot, 'target')
  const alias = join(testRoot, 'alias')
  const independent = join(testRoot, 'independent')

  mkdirSync(target)

  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')

  assert.throws(
    () => assertAcpDirectories(target, alias, []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(target, join(alias, 'missing', 'child'), []),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(join(alias, 'missing'), independent, [target]),
    new RegExp('独立且不能嵌套'),
  )

  assert.throws(
    () => assertAcpDirectories(independent, target, [join(alias, 'missing')]),
    new RegExp('独立且不能嵌套'),
  )

  assert.doesNotThrow(() =>
    assertAcpDirectories(join(alias, 'first'), join(target, 'second'), [
      independent,
    ]),
  )
})
