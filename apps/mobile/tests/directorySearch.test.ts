import assert from 'node:assert/strict'
import test from 'node:test'
import type { RemoteDirectoryPage } from '../src/types/protocol'
import { searchDirectoryEntries } from '../src/pages/workspace/components/sidebar/directorySearch'

const page: RemoteDirectoryPage = {
  path: 'D:/Project',
  parentPath: 'D:/',
  entries: [
    { name: '.cache', path: 'D:/Project/.cache' },
    { name: 'apps', path: 'D:/Project/apps' },
    { name: 'config', path: 'D:/Project/config' },
  ],
  nextCursor: null,
}

test('directory search filters the current page by a case-insensitive name fragment', () => {
  assert.deepEqual(searchDirectoryEntries(page, 'APP'), [page.entries[1]])
})

test('directory search accepts a full path and searches by its final segment', () => {
  assert.deepEqual(searchDirectoryEntries(page, 'D:\\Project\\con'), [
    page.entries[2],
  ])
})

test('directory search shows all entries when input is empty or equals the current path', () => {
  assert.deepEqual(searchDirectoryEntries(page, ''), page.entries)

  assert.deepEqual(searchDirectoryEntries(page, 'd:/project/'), page.entries)
})

test('directory search returns no entries for an unmatched fragment or missing page', () => {
  assert.deepEqual(searchDirectoryEntries(page, 'missing'), [])

  assert.deepEqual(searchDirectoryEntries(null, 'apps'), [])
})
