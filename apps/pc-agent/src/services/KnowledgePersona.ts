import {
  knowledgeCategories,
  knowledgePersonaCategory,
  knowledgePersonaSourceTypes,
  type KnowledgeFinding,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'

const sections = {
  background: '背景与能力边界',
  decisions: '判断原则与取舍',
  preferences: '偏好与红线',
  workflow: '思考习惯与工作流',
  voice: '沟通与写作风格',
  practices: '可复用的经验',
} as const
type Section = keyof typeof sections
type PersonaRule = {
  section: Section
  when: string
  rule: string
  exception?: string
  sources: string[]
}

export const personaInstruction =
  '同一 JSON 中另加 "personaRules" 数组。每项必须包含 section、when、rule、sources，可补 exception。section 的标识和含义为 ' +
  JSON.stringify(sections) +
  '。when 写适用场景，rule 写用户在该场景如何判断或行动，exception 写会改变选择的条件，sources 写支持这条规则的原资料 id。' +
  '这组资料类型专用于提炼框架 ' +
  JSON.stringify(knowledgePersonaSourceTypes) +
  '。' +
  '优先采用本人明确说过的取舍、可核对的判断案例和多次实践。结合案例中的不同选项、排除理由、当时限制和验证结果。单一案例只写可证实的场景，后来的明确修正优先。' +
  '工作产出、学习、项目历史和兴趣是上下文。别把别人的观点、AI 的回答、模板示例、闲聊、临时情绪或已经推翻的做法写成本人原则。' +
  '保留必要的例外和未知。请省略身份号码、联系方式、门牌地址、客户信息、凭据和口令。每个分类最多两项，总计最多八项；缺少证据可给空数组并提出补充问题。'

/** 移除画像不需要的常见凭据、联系方式和带标签的个人信息。
 * @param value 将提供给模型或保存为指南的文本。
 */
export function redactPersonaText(value: string) {
  return value
    .replace(
      new RegExp(
        '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)',
        'gi',
      ),
      '[已隐去]',
    )
    .replace(
      new RegExp(
        '^[ \\t]*(?:[-*>]|\\d+[.)])?[ \\t]*(?:手机(?:号码?)?|电话|身份证(?:号(?:码)?)?|住址|地址|客户(?:信息|名称|姓名)?|密码|口令|密钥)[ \\t]*[：:=][^\\r\\n]*',
        'gmu',
      ),
      '[已隐去]',
    )
    .replace(
      new RegExp(
        '\\b(?:[a-z][\\w.-]*[_-])?(?:authorization|password|passwd|(?:api|access)[-_ ]?key|secret|token|cookie)["\']?[ \\t]*[:=][ \\t]*(?:bearer[ \\t]+)?(?:"[^"\\r\\n]*"|\'[^\'\\r\\n]*\'|[^\\s,;，；}]+)',
        'gi',
      ),
      '[已隐去]',
    )
    .replace(
      new RegExp(
        '\\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\\w-]{8,}',
        'gi',
      ),
      '[已隐去]',
    )
    .replace(
      new RegExp('\\b(?:1[3-9]\\d{9}|[1-9]\\d{16}[\\dXx])\\b', 'g'),
      '[已隐去]',
    )
    .replace(
      new RegExp('[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}', 'gi'),
      '[已隐去]',
    )
}

/** Normalize one short, single-line field for the published decision guide.
 * @param value Raw model field.
 * @param limit Maximum readable length.
 */
function ruleText(value: unknown, limit: number) {
  return typeof value === 'string'
    ? redactPersonaText(value)
        .replace(new RegExp('\\s+', 'g'), ' ')
        .trim()
        .slice(0, limit)
    : ''
}

/** Keep only applicable rules grounded in the current analysis inputs.
 * @param value Model response field.
 * @param sources Original source IDs available to the current processing stage.
 */
export function readPersonaRules(
  value: unknown,
  sources: Pick<KnowledgeSource, 'id'>[],
): PersonaRule[] {
  if (!Array.isArray(value)) {
    return []
  }
  const available = new Set(sources.map(({ id }) => id))
  const rules: PersonaRule[] = []

  for (const entry of value.slice(0, 24)) {
    if (
      !entry ||
      typeof entry.section !== 'string' ||
      !Object.hasOwn(sections, entry.section) ||
      !Array.isArray(entry.sources)
    ) {
      continue
    }
    const section = entry.section as Section
    const when = ruleText(entry.when, 120)
    const rule = ruleText(entry.rule, 260)
    const exception = ruleText(entry.exception, 140)
    const ids = [
      ...new Set<string>(
        entry.sources.filter((id: string) => available.has(id)),
      ),
    ].slice(0, 4)

    if (
      when &&
      rule &&
      ids.length &&
      !rules.some((item) => item.rule === rule && item.when === when) &&
      rules.filter((item) => item.section === section).length < 2
    ) {
      rules.push({
        section,
        when,
        rule,
        exception: exception || undefined,
        sources: ids,
      })
    }

    if (rules.length === 8) {
      break
    }
  }

  return rules
}

/** Produce a portable guide and retain its source links in the profile UI.
 * @param rules Validated, source-backed statements with a scope of application.
 * @param findings Other conclusions used to cite a guide with insufficient rules.
 * @param questions Follow-up questions raised by the analysis.
 */
export function personaFinding(
  rules: PersonaRule[],
  findings: KnowledgeFinding[],
  questions: string[],
): KnowledgeFinding | undefined {
  const observations = rules.length
    ? []
    : findings
        .filter(({ category }) =>
          [
            'reasoning',
            'basics',
            'personality',
            'communication',
            'work',
            'knowledge',
          ].includes(category),
        )
        .slice(0, 4)
  const evidence = rules.length
    ? rules
    : observations.length
      ? observations
      : findings
  const sources = [...new Set(evidence.flatMap((item) => item.sources))]

  if (!sources.length) {
    return
  }
  const references = new Map(
    sources.map((id, index) => [id, '[' + (index + 1) + ']']),
  )
  const paragraphs = Object.entries(sections).flatMap(([section, title]) => {
    const items = rules.filter((item) => item.section === section)

    return items.length
      ? [
          '## ' + title,
          items
            .map(
              ({ when, rule, exception, sources: ids }) =>
                '- **适用情境** ' +
                when +
                '\n' +
                '  - **怎么做** ' +
                rule +
                '\n' +
                (exception ? '  - **例外** ' + exception + '\n' : '') +
                '  - **依据** ' +
                ids.map((id) => references.get(id)).join(' ') +
                (ids.length === 1 ? '（单份资料，仅用于相符情境）' : ''),
            )
            .join('\n'),
        ]
      : []
  })
  const next = questions.map((value) => ruleText(value, 200)).filter(Boolean)
  const markdown = rules.length
    ? [
        '先核对当前目标和约束，再用相符的规则比较选项、说明取舍，并给出验证步骤。不确定时向本人核实。',
        ...paragraphs,
      ]
    : [
        '现有资料尚不足以提炼可复用的做法。可补充本人明确说过的原则，或带备选方案、取舍理由和结果的真实案例。',
      ]

  if (observations.length) {
    markdown.push(
      '## 可核对的观察',
      observations
        .map(
          ({ category, markdown: text, sources: ids }) =>
            '- **' +
            knowledgeCategories[category] +
            '** ' +
            ruleText(text, 320) +
            ' ' +
            ids.map((id) => references.get(id)).join(' '),
        )
        .join('\n'),
    )
  }

  if (next.length) {
    markdown.push('## 待核对', next.map((item) => '- ' + item).join('\n'))
  }

  return {
    category: knowledgePersonaCategory,
    sources,
    markdown: markdown.join('\n\n'),
  }
}
