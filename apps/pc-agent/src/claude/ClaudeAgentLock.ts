import { acquireAgentLock } from '../services/AgentLock'

/** Acquire one writer for this Claude data directory before recovering history.
 * @param directory Dedicated Claude proxy directory.
 */
export function acquireClaudeLock(directory: string) {
  return acquireAgentLock(directory, 'Claude')
}
