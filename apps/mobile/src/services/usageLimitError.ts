/** 识别 CLI 明确的额度耗尽错误，不把普通限流或其他失败当成额度错误。
 * @param text CLI 返回的原始错误或已本地化文案。
 */
export function isUsageLimitError(text: string) {
  return new RegExp(
    "you(?:'|’)ve hit your usage limit|usage limit (?:has been )?(?:reached|exceeded)|已达到当前账户的使用额度上限",
    'i',
  ).test(text)
}

/** 将已知额度错误转成中文，保留原始恢复时间和官方链接；未知文案原样展示。
 * @param text CLI 返回的原始错误。
 */
export function localizeUsageLimitError(text: string) {
  if (
    !isUsageLimitError(text) ||
    text.includes('已达到当前账户的使用额度上限')
  ) {
    return text
  }

  const links = [
    ...text.matchAll(
      new RegExp('https:\\/\\/chatgpt\\.com\\/[^\\s)。,]+', 'g'),
    ),
  ].map((match) => match[0].replace(new RegExp('[.,;]+$'), ''))
  const retry = new RegExp('try again at\\s+(.+?)(?:\\.\\s*$|$)', 'i').exec(
    text,
  )?.[1]

  return [
    '已达到当前账户的使用额度上限。',
    retry
      ? `请在 ${retry} 后重试（时间以电脑端提示为准）。`
      : '请等待额度恢复后重试。',
    links.length
      ? '也可以升级套餐或购买更多额度：' + [...new Set(links)].join('，')
      : '',
  ]
    .filter(Boolean)
    .join('\n')
}
