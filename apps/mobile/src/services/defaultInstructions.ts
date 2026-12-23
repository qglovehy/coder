import { agentInstructionsLimit } from '@coder/protocol/settings'
import {
  DEFAULT_CUSTOM_INSTRUCTIONS,
  upgradeFullStackPrompt,
} from '@coder/protocol/fullStackPrompt'

export { DEFAULT_CUSTOM_INSTRUCTIONS }

/** 规范默认智能体提示词，保留已有自定义内容。
 * @param value 保存或恢复的提示词内容。
 */
export function normalizeCustomInstructions(value: unknown): string {
  const instructions =
    typeof value === 'string'
      ? value.trim().slice(0, agentInstructionsLimit)
      : ''

  return instructions
    ? upgradeFullStackPrompt(instructions)
    : DEFAULT_CUSTOM_INSTRUCTIONS
}
