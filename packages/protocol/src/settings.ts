export const agentInstructionsLimit = 16000

/** 只接受一个完整邮箱地址，不接受收件人列表和邮件头。
 * @param value 用户输入的邮箱地址。
 */
export function validEmail(value: string) {
  return (
    value.length <= 254 &&
    new RegExp(
      '^[^\\s@,;<>\\r\\n]+@[^\\s@,;<>\\r\\n]+\\.[^\\s@,;<>\\r\\n]+$',
    ).test(value)
  )
}
