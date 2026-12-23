import type { RemoteDirectoryPage } from '@/types/protocol'

/** Filter the current directory by the final path segment being typed.
 * @param page Current directory page.
 * @param inputPath Path currently entered by the user.
 */
export function searchDirectoryEntries(
  page: RemoteDirectoryPage | null,
  inputPath: string,
) {
  if (!page) {
    return []
  }

  const normalizedInput = inputPath.trim().replace(new RegExp('[\\\\/]+$'), '')
  const normalizedPath = page.path.trim().replace(new RegExp('[\\\\/]+$'), '')

  if (
    !normalizedInput ||
    normalizedInput.toLocaleLowerCase() === normalizedPath.toLocaleLowerCase()
  ) {
    return page.entries
  }

  const keyword =
    normalizedInput.split(new RegExp('[\\\\/]')).pop()?.toLocaleLowerCase() || ''

  if (!keyword) {
    return page.entries
  }

  return page.entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(keyword),
  )
}
