export function prepareUninstaller(
  workspace?: string,
  directory?: string,
  options?: { openBrowser?: boolean },
): Promise<{ staging: string; origin: string; token: string }>
