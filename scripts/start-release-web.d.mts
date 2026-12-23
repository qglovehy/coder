/** Start or reuse the packaged workbench's local web service.
 * @param options Private configuration directory used by the running agent.
 */
export function ensureReleaseWeb(options?: {
  directory?: string
}): Promise<{ port: number; url: string }>

/** Reconnect the running web service to active storage during migration.
 * @param directory Private path used by the current web service.
 * @param workspace Installation that owns the active web service.
 */
export function suspendReleaseWebForStorage(
  directory: string,
  workspace?: string,
): Promise<((activeDirectory?: string) => Promise<unknown>) | undefined>
