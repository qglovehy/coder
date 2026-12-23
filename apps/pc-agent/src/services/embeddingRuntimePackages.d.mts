export const runtimeManifest: {
  name: string
  version: string
  dependencies: Record<string, string>
}
export const runtimeLockText: string
export const runtimeRevision: string
export const runtimeTargets: readonly string[]
export const runtimeTarget: string
export interface RuntimePackage {
  name: string
  url: string
  integrity: string
  filename: string
}
export interface RuntimeArtifact {
  path: string
  integrity: string
}
export function runtimePackages(target: string): RuntimePackage[]
export function runtimeArtifact(integrity: string): string
export function runtimeNpm(node?: string): string
export function cacheRuntimeArtifacts(
  files: RuntimeArtifact[],
  cache: string,
  npm: string,
): Promise<void>
export function downloadRuntimeArtifact(
  dependency: RuntimePackage,
  destination: string,
  cache: string,
  npm: string,
): Promise<void>
export function pruneRuntimePlatforms(
  directory: string,
  platform: string,
  arch: string,
): void
