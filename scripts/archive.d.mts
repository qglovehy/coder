export function extractArchive(
  archive: string,
  directory: string,
  options?: {
    prefix?: string
    maxBytes?: number
    maxFiles?: number
    maxEntries?: number
    privateFiles?: boolean
  },
): Promise<{ files: number; bytes: number }>
