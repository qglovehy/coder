import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import YAML from 'yaml'
import {
  skillDescriptionLimit,
  skillMarkdownLimit,
  skillNameLimit,
  type ManagedSkillCatalog,
  type ManagedSkillDocument,
  type ManagedSkillSummary,
} from '@coder/protocol/skillManagement'
import { sharedCodexSkillDirectory } from '../config/codex'
import { readDesktopSkills } from './DesktopSkills'
import type { RemoteSkillCatalog } from '@coder/protocol/remote'

type SkillEntry = {
  path: string
  summary: ManagedSkillSummary
  discoverable?: boolean
}
type Payload = Record<string, unknown>

/** 生成不依赖客户端文件路径的标识与文档版本。
 * @param value 规范路径或文档文本。
 */
function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

/** 生成平台一致的技能路径标识。
 * @param path 由代理确认的技能路径。
 */
function skillPathId(path: string) {
  const normalized = join(path)

  return digest(
    process.platform === 'win32' ? normalized.toLowerCase() : normalized,
  )
}

/** 将受限大小的 SKILL.md 读入内存。
 * @param path 服务端技能目录中的文件。
 */
function readMarkdown(path: string) {
  const file = lstatSync(path)

  if (!file.isFile() || file.size > skillMarkdownLimit) {
    throw new Error('技能文件不可读或超过 256 KB')
  }

  return readFileSync(path, 'utf8')
}

/** 拆出元数据与正文，保留原 frontmatter 以供编辑。
 * @param markdown 完整 SKILL.md 内容。
 */
function parseSkill(markdown: string) {
  const match = new RegExp(
    '^\\uFEFF?---\\r?\\n([\\s\\S]*?)\\r?\\n---[ \\t]*(?:\\r?\\n|$)',
  ).exec(markdown)
  const fields = YAML.parseDocument(match?.[1] ?? '{}')

  return {
    header: match?.[0] ?? '',
    fields,
    name: fields.get('name'),
    description: fields.get('description'),
    body: markdown
      .slice(match?.[0].length ?? 0)
      .replace(new RegExp('^\\r?\\n'), ''),
  }
}

/** 校验输入并保留其他 YAML 字段及未修改的 Markdown。
 * @param payload 表单字段。
 * @param original 已保存文档，新建时为空。
 */
function skillMarkdown(payload: Payload, original = '') {
  const previous = parseSkill(original)
  const name = typeof payload.name === 'string' ? payload.name.trim() : ''
  const description =
    typeof payload.description === 'string' ? payload.description.trim() : ''
  const body = payload.body

  if (
    name !== previous.name &&
    (!new RegExp('^[a-z0-9]+(?:-[a-z0-9]+)*$').test(name) ||
      name.length > skillNameLimit ||
      new RegExp('^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$').test(name))
  ) {
    throw new Error('技能名称须为 1–64 个小写字母、数字或短横线')
  }

  if (
    description !== previous.description &&
    (!description || description.length > skillDescriptionLimit)
  ) {
    throw new Error('请输入 1–1024 个字符的技能说明')
  }

  if (typeof body !== 'string' || !body.trim() || body.includes('\0')) {
    throw new Error('请输入技能正文')
  }

  if (previous.fields.errors.length) {
    throw new Error('SKILL.md 的 YAML 元数据格式无效')
  }

  const metadataChanged =
    name !== previous.name || description !== previous.description
  let header = previous.header

  if (metadataChanged || !header) {
    previous.fields.set('name', name)

    previous.fields.set('description', description)

    header = '---\n' + String(previous.fields) + '---\n'
  }

  const markdown =
    !metadataChanged && body === previous.body
      ? original
      : header.trimEnd() + '\n\n' + body + (body.endsWith('\n') ? '' : '\n')

  if (Buffer.byteLength(markdown, 'utf8') > skillMarkdownLimit) {
    throw new Error('技能文件不能超过 256 KB')
  }

  return { name, markdown }
}

/** 读取真实目录，拒绝通过符号链接或联接点修改其他位置。
 * @param path 已配置的目录或由服务构造的子目录。
 * @param create 是否允许创建目录。
 */
function trustedDirectory(path: string, create = false) {
  if (create) {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  }

  if (
    !lstatSync(path).isDirectory() ||
    skillPathId(realpathSync(path)) !== skillPathId(path)
  ) {
    throw new Error('技能目录不可用，请检查电脑端配置')
  }
}

/** 管理 CodeR 共用技能与桌面 Codex 用户技能。 */
export class SkillManagement {
  private external = new Map<string, SkillEntry>()
  private scan?: ReturnType<typeof readDesktopSkills>

  /** 配置可管理的两处技能目录及桌面只读发现函数。
   * @param shared CodeR 共用技能目录。
   * @param desktop 桌面 Codex 用户技能目录。
   * @param discover 桌面系统、插件与兼容技能的原生目录查询。
   */
  constructor(
    private shared = sharedCodexSkillDirectory(),
    private desktop = join(
      process.env.CODER_DESKTOP_HOME || join(homedir(), '.codex'),
      'skills',
    ),
    private discover = readDesktopSkills,
  ) {}

  /** 收集标准目录中的用户技能，故意不扫描隐藏目录和联接点。
   * @param root 用户技能目录。
   * @param source 技能所属来源。
   */
  private userEntries(root: string, source: 'shared' | 'desktop') {
    const entries: SkillEntry[] = []

    if (!existsSync(root)) {
      return entries
    }

    trustedDirectory(root)

    for (const directory of readdirSync(root, { withFileTypes: true })) {
      if (!directory.isDirectory() || directory.name.startsWith('.')) {
        continue
      }

      const path = join(root, directory.name, 'SKILL.md')

      try {
        const content = parseSkill(readMarkdown(path))

        entries.push({
          path,
          discoverable:
            !content.fields.errors.length &&
            typeof content.name === 'string' &&
            Boolean(content.name.trim()) &&
            typeof content.description === 'string' &&
            Boolean(content.description.trim()),
          summary: {
            id: skillPathId(path),
            name:
              typeof content.name === 'string' ? content.name : directory.name,
            description:
              typeof content.description === 'string'
                ? content.description
                : '',
            source,
            editable: true,
          },
        })
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
          entries.push({
            path,
            summary: {
              id: skillPathId(path),
              name: directory.name,
              description: '',
              source,
              editable: false,
            },
          })
        }
      }
    }

    return entries
  }

  /** 合并两处用户目录，过滤重复文件。
   * @returns 当前可管理的技能。
   */
  private users() {
    const entries = new Map<string, SkillEntry>()

    for (const entry of [
      ...this.userEntries(this.desktop, 'desktop'),
      ...this.userEntries(this.shared, 'shared'),
    ]) {
      entries.set(entry.summary.id, entry)
    }

    return entries
  }

  /** Codex 接入暂不可用时，直接发现 CodeR 共用目录里的实际技能文件。 */
  sharedCatalog(): RemoteSkillCatalog {
    return {
      skills: this.userEntries(this.shared, 'shared')
        .filter(({ discoverable }) => discoverable)
        .map(({ path, summary }) => ({
          name: summary.name,
          displayName: summary.name,
          description: summary.description,
          path: path.replace(new RegExp('\\\\', 'g'), '/'),
          enabled: true,
        })),
      errors: [],
    }
  }

  /** 罗列当前技能，桌面扫描失败时仍可管理用户目录。 */
  async list(): Promise<ManagedSkillCatalog> {
    let warning: string | undefined
    const entries = this.users()
    const scan = (this.scan ??= this.discover(process.cwd()))

    try {
      const { data } = await scan
      const external = new Map<string, SkillEntry>()

      for (const skill of data.flatMap(({ skills }) => skills)) {
        if (
          !isAbsolute(skill.path) ||
          basename(skill.path) !== 'SKILL.md' ||
          skill.scope?.toLowerCase() === 'repo'
        ) {
          continue
        }

        const path = join(skill.path)
        const id = skillPathId(path)

        if (!entries.has(id) && existsSync(path)) {
          external.set(id, {
            path,
            summary: {
              id,
              name: skill.name,
              description: skill.description,
              source: 'external',
              editable: false,
            },
          })
        }
      }

      this.external = external

      if (data.some(({ errors }) => errors.length)) {
        warning = '部分桌面技能无法读取'
      }
    } catch {
      warning = '桌面技能目录暂时无法读取'
    } finally {
      if (this.scan === scan) {
        this.scan = undefined
      }
    }

    const skills = [...entries.values(), ...this.external.values()]
      .filter(({ path, summary }) => summary.editable || existsSync(path))
      .map(({ summary }) => summary)
      .sort(
        (a, b) =>
          Number(b.editable) - Number(a.editable) ||
          a.name.localeCompare(b.name),
      )

    return { skills, warning }
  }

  /** 根据服务端目录读取技能，拒绝任意路径和只读来源的写入。
   * @param id 列表中的不透明技能标识。
   * @param editing 是否要修改技能。
   */
  private entry(id: unknown, editing = false) {
    const entry =
      typeof id === 'string'
        ? (this.users().get(id) ?? this.external.get(id))
        : undefined

    if (!entry || (editing && !entry.summary.editable)) {
      throw new Error('技能不存在或不可修改')
    }

    if (entry.summary.editable) {
      trustedDirectory(dirname(entry.path))
    }

    return entry
  }

  /** 获取弹窗使用的完整 Markdown 与可编辑正文。
   * @param id 当前技能标识。
   */
  read(id: unknown): ManagedSkillDocument {
    const entry = this.entry(id)
    const markdown = readMarkdown(entry.path)

    return {
      ...entry.summary,
      markdown,
      body: parseSkill(markdown).body,
      revision: digest(markdown),
    }
  }

  /** 保存新技能或原地替换现有技能入口文件。
   * @param payload 表单字段和编辑时读取的版本。
   */
  save(payload: Payload) {
    if (payload.id === undefined) {
      const { name, markdown } = skillMarkdown(payload)

      trustedDirectory(this.shared, true)
      const destination = join(this.shared, name)

      if (
        existsSync(destination) ||
        [...this.users().values()].some(
          ({ summary }) => summary.source === 'shared' && summary.name === name,
        )
      ) {
        throw new Error('同名技能已存在')
      }

      const staging = mkdtempSync(join(dirname(this.shared), '.new-skill-'))
      const file = join(staging, 'SKILL.md')

      try {
        writeFileSync(file, markdown, { mode: 0o600 })

        renameSync(staging, destination)
      } finally {
        if (existsSync(staging)) {
          if (existsSync(file)) {
            unlinkSync(file)
          }

          rmdirSync(staging)
        }
      }

      return this.read(skillPathId(join(destination, 'SKILL.md')))
    }

    const { path, summary } = this.entry(payload.id, true)
    const current = readMarkdown(path)

    this.checkRevision(current, payload.revision)
    const { name, markdown } = skillMarkdown(payload, current)

    if (
      name !== summary.name &&
      [...this.users().values()].some(
        ({ summary: other }) =>
          other.id !== summary.id &&
          other.source === summary.source &&
          other.name === name,
      )
    ) {
      throw new Error('同名技能已存在')
    }

    if (current !== markdown) {
      const temporary = join(dirname(path), '.' + randomUUID() + '.tmp')

      try {
        writeFileSync(temporary, markdown, { flag: 'wx', mode: 0o600 })

        renameSync(temporary, path)
      } finally {
        if (existsSync(temporary)) {
          unlinkSync(temporary)
        }
      }
    }

    return this.read(summary.id)
  }

  /** 将整个技能目录移出 CLI 扫描范围，保留其随附资源。
   * @param payload 要删除的技能及确认时读取的版本。
   */
  delete(payload: Payload) {
    const { path } = this.entry(payload.id, true)

    this.checkRevision(readMarkdown(path), payload.revision)
    const directory = dirname(path)
    const recovery = join(dirname(dirname(directory)), 'skills-trash')

    trustedDirectory(recovery, true)

    renameSync(
      directory,
      join(recovery, randomUUID() + '-' + basename(directory)),
    )

    return { deleted: true }
  }

  /** 拒绝覆盖其他窗口或编辑器新写入的内容。
   * @param markdown 当前磁盘正文。
   * @param revision 用户操作时记录的版本。
   */
  private checkRevision(markdown: string, revision: unknown) {
    if (revision !== digest(markdown)) {
      throw new Error('技能已发生变化，请重新打开后再试')
    }
  }
}
