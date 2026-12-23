export const projectRoot: string
export const privateConfigMigrationMarker: string
export function realLocation(path: string): string
export function privateConfigAnchor(environment?: NodeJS.ProcessEnv): string
export function privateConfigLocation(
  anchor: string,
): { id: string; target: string; previous: string[] } | undefined
export function followPrivateConfigPath<T extends string | undefined>(
  path: T,
  environment?: NodeJS.ProcessEnv,
): T
export function privateConfigDirectory(environment?: NodeJS.ProcessEnv): string
export function privateConfigStoragePath(directory?: string): string
export function privateConfigAvailability(environment?: NodeJS.ProcessEnv): {
  status: 'available' | 'missing' | 'offline'
  path?: string
  target?: string
}
export function privateConfigFile(name: string): string
export function localConfigFile(name: string, legacy: string): string
export function agentEnvironmentFile(path?: string | URL): string
export function initializeAgentEnvironment(): string
export function loadLocalAgentEnvironment(path?: string | URL): void
export function agentProjectsFile(): string
export function agentRemoteFile(): string
export function agentLocalProjectsFile(): string
export function mobilePackFile(path?: string): string
