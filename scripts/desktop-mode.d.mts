export function desktopMode(
  directory: string,
  platform: string,
  enabled?: unknown,
): { supported: boolean; enabled: boolean; browserMissing?: boolean }

export function openWorkspaceTarget(
  url: string,
  options?: { directory?: string },
): Promise<void>
