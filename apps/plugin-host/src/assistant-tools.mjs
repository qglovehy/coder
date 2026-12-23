import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { feedUrl, readFeed, readPublicText } from './assistant-feed.mjs'
import { textTools, transform } from './text-tools.mjs'
import { executeAssistantCode } from './assistant-code.mjs'

export const assistantToolPrefix = 'r-tool-'
const version = '1.0.0'
const entry = 'export const createPlugin = (api) => api.assistantTool()\n'
const trustedEntry =
  'data:text/javascript;base64,' + Buffer.from(entry).toString('base64')

/** 检查结构中只包含该操作声明的字段。
 * @param value 模型输出或操作参数。
 * @param keys 允许出现的字段。
 */
function only(value, keys) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  )
}

/** 只反馈字段名，不把配置值带进错误提示或模型请求。
 * @param value 待检查的对象。
 * @param path 字段在工具定义中的位置。
 * @param required 必填字段。
 * @param optional 可选字段。
 */
function checkFields(value, path, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(path + ' 必须是对象')
  }
  const missing = required.filter((key) => !Object.hasOwn(value, key))
  const extra = Object.keys(value)
    .filter((key) => !required.includes(key) && !optional.includes(key))
    .map((key) =>
      new RegExp('^[a-zA-Z_][a-zA-Z0-9_]{0,39}$').test(key) ? key : '未知字段',
    )

  if (missing.length || extra.length) {
    const details = [
      missing.length && '缺少 ' + missing.join('、'),
      extra.length && '多出 ' + extra.slice(0, 4).join('、'),
    ].filter(Boolean)
    throw new Error('工具定义无效，' + path + ' ' + details.join('，'))
  }
}

/** 检查名称和用途，可直接显示在工具面板。
 * @param value 拟展示的名称或用途。
 * @param limit 字数上限。
 * @param field 用于指出无效字段。
 */
function label(value, limit, field) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > limit ||
    new RegExp('[\\r\\n]', 'u').test(value) ||
    value.includes('\0')
  ) {
    throw new Error(
      'definition.' + field + ' 必须为非空单行文本，最多 ' + limit + ' 字',
    )
  }

  return value.trim()
}

/** 校验已登记的旧配方和新工具的代码定义。
 * @param value 工具名称、用途和所选操作。
 */
function definition(value) {
  checkFields(value, 'definition', ['name', 'description', 'recipe'])

  if (
    !value.recipe ||
    typeof value.recipe !== 'object' ||
    Array.isArray(value.recipe)
  ) {
    throw new Error('definition.recipe 必须是对象')
  }

  const name = label(value.name, 80, 'name')
  const description = label(value.description, 300, 'description')
  const recipe = value.recipe

  if (recipe.type === 'code') {
    checkFields(
      recipe,
      'definition.recipe',
      ['type', 'input', 'code'],
      ['source'],
    )

    if (
      typeof recipe.code !== 'string' ||
      !recipe.code.trim() ||
      recipe.code.length > 16000
    ) {
      throw new Error(
        'recipe.code 必须为非空 JavaScript 函数字符串，最多 16000 字',
      )
    }

    if (!['none', 'text'].includes(recipe.input)) {
      throw new Error('recipe.input 只能为 none 或 text')
    }
    const source = recipe.source

    if (
      source !== undefined &&
      !(
        (only(source, ['url']) && typeof source.url === 'string') ||
        (only(source, ['tool', 'arguments']) &&
          typeof source.tool === 'string' &&
          new RegExp('^[a-z][a-z0-9-]{0,47}__[a-zA-Z][\\w-]{0,63}$').test(
            source.tool,
          ) &&
          !source.tool.startsWith(assistantToolPrefix) &&
          source.arguments &&
          typeof source.arguments === 'object' &&
          !Array.isArray(source.arguments) &&
          JSON.stringify(source.arguments).length <= 8000)
      )
    ) {
      throw new Error('工具只可绑定一个公开地址或已启用的只读工具')
    }

    return {
      name,
      description,
      recipe: {
        type: 'code',
        code: recipe.code.trim(),
        input: recipe.input,
        ...(source && {
          source: Object.hasOwn(source, 'url')
            ? { url: feedUrl(source.url).href }
            : { tool: source.tool, arguments: source.arguments },
        }),
      },
    }
  }

  if (
    recipe.type === 'feed' &&
    only(recipe, ['type', 'url', 'limit']) &&
    Number.isInteger(recipe.limit) &&
    recipe.limit >= 1 &&
    recipe.limit <= 10
  ) {
    return {
      name,
      description,
      recipe: {
        type: 'feed',
        url: feedUrl(recipe.url).href,
        limit: recipe.limit,
      },
    }
  }

  if (
    recipe.type !== 'text' ||
    !only(recipe, ['type', 'operations']) ||
    !Array.isArray(recipe.operations) ||
    !recipe.operations.length ||
    recipe.operations.length > 10
  ) {
    throw new Error('工具定义无效')
  }

  const operations = recipe.operations.map((step) => {
    if (
      !only(step, ['op', 'arg']) ||
      typeof step.op !== 'string' ||
      !Object.hasOwn(textTools, step.op)
    ) {
      throw new Error('工具定义包含未知文本操作')
    }

    transform(step.op, { text: '', arg: step.arg })

    return { op: step.op, ...(step.arg !== undefined && { arg: step.arg }) }
  })

  return { name, description, recipe: { type: 'text', operations } }
}

/** 把同样的能力映射到同一个 ID，显示名称的变化不产生副本。
 * @param input 模型给出的工具定义或已经登记的定义。
 * @param identity 宿主验证过的原工具编号与版本，模型不能指定。
 */
export function assistantPackage(input, identity) {
  const spec = definition(input)
  const recipeId =
    assistantToolPrefix +
    createHash('sha256')
      .update(JSON.stringify(spec.recipe))
      .digest('hex')
      .slice(0, 32)
  const id = identity?.id ?? recipeId
  const manifest = {
    apiVersion: 1,
    id,
    name: spec.name,
    entry: 'index.mjs',
    version: identity?.version ?? version,
    capabilities: [],
  }
  const json = JSON.stringify(spec)
  const digest = createHash('sha256')
    .update(JSON.stringify([manifest, entry, json]))
    .digest('hex')

  return {
    id,
    recipeId,
    manifest,
    files: { 'index.mjs': entry, 'definition.json': json },
    spec,
    digest,
  }
}

/** 读取已登记工具并检查安装内容，避免加载替换过的包。
 * @param item 宿主已发现的工具目录。
 * @param digest 安装时记录的摘要。
 */
export function registeredAssistantPackage(item, digest) {
  if (!item || item.builtin || !digest) {
    throw new Error('工具未通过安装验证')
  }

  const pkg = assistantPackage(
    JSON.parse(readFileSync(join(item.root, 'definition.json'), 'utf8')),
    item.manifest,
  )

  if (
    JSON.stringify(item.manifest) !== JSON.stringify(pkg.manifest) ||
    pkg.digest !== digest ||
    Object.entries(pkg.files).some(
      ([file, contents]) =>
        readFileSync(join(item.root, file), 'utf8') !== contents,
    )
  ) {
    throw new Error('工具安装文件发生变化，请检查工具列表')
  }

  return pkg
}

/** 调用已知入口，不从安装目录加载可执行代码。
 * @param pkg 摘要已核对的工具包。
 * @param readTool 从宿主读取已启用的只读工具。
 */
export async function loadAssistantInstance(pkg, readTool) {
  const { createPlugin } = await import(trustedEntry)

  return createPlugin({
    assistantTool: () => assistantInstance(pkg.spec, readTool),
  })
}

/** 执行已校验的文本定义。
 * @param operations 已校验的文本操作。
 * @param text 用户传入的原始文本。
 */
function runText(operations, text) {
  return operations.reduce(
    (result, { op, arg }) => transform(op, { text: result.text, arg }),
    { text },
  )
}

/** 用离线样本验证新工具，失败时不登记。
 * @param pkg 待启用的代码工具。
 * @param sample 样本输入、可选数据源及预期结果。
 * @param includeOutput 编写会话可读取有长度限制的实际和预期输出。
 */
export async function verifyAssistantSample(
  pkg,
  sample,
  includeOutput = false,
) {
  const { recipe } = pkg.spec

  if (
    !only(sample, ['text', 'source', 'expected']) ||
    (recipe.input === 'text'
      ? typeof sample.text !== 'string' || sample.text.length > 4000
      : sample.text !== undefined) ||
    (recipe.source
      ? typeof sample.source !== 'string' ||
        !sample.source ||
        sample.source.length > 8000
      : sample.source !== undefined) ||
    typeof sample.expected !== 'string' ||
    sample.expected.length > 4000
  ) {
    throw new Error(
      '工具未通过样本验证，请按 input 和 source 检查 sample.text、sample.source 和 sample.expected 的类型与长度',
    )
  }

  const output = await executeAssistantCode(
    recipe.code,
    sample.text ?? '',
    sample.source ?? '',
    undefined,
    true,
  )

  if (output.text !== sample.expected) {
    const message =
      '工具未通过样本验证，试跑原文与 sample.expected 不一致，请检查算法、空格和换行'
    const details = includeOutput
      ? '\n实际输出：' +
        JSON.stringify(output.text.slice(0, 500)) +
        '\n预期输出：' +
        JSON.stringify(sample.expected.slice(0, 500))
      : ''

    throw new Error(message + details)
  }
}

/** 通过标准插件接口提供面板和运行入口。
 * @param spec 已验证并登记的工具定义。
 * @param readTool 从宿主读取已启用的只读工具。
 */
function assistantInstance(spec, readTool) {
  const { name, description, recipe } = spec
  const usesText = recipe.type === 'text' || recipe.input === 'text'
  const view = () => ({
    title: name,
    fields: usesText
      ? [{ key: 'text', label: '输入文本', type: 'textarea', required: true }]
      : [],
    actions: [
      { id: 'run', label: recipe.type === 'feed' ? '获取最新条目' : '运行' },
    ],
  })
  const run = async (operation, input, options) => {
    if (
      operation !== 'run' ||
      !only(
        input,
        usesText ? ['text', '_coderOperationId'] : ['_coderOperationId'],
      )
    ) {
      throw new Error('工具操作或参数无效')
    }

    if (
      usesText &&
      (typeof input.text !== 'string' || input.text.length > 24000)
    ) {
      throw new Error('请输入 24000 字以内的文本')
    }

    if (recipe.type === 'text') {
      return runText(recipe.operations, input.text)
    }

    if (recipe.type === 'code') {
      const signal = options?.signal
      const source = recipe.source?.url
        ? await readPublicText(recipe.source.url, signal)
        : recipe.source?.tool
          ? await readTool(recipe.source, signal)
          : ''

      return executeAssistantCode(recipe.code, input.text ?? '', source, signal)
    }

    return readFeed(recipe.url, recipe.limit, options?.signal)
  }

  return {
    view,
    concurrentTools: true,
    invoke: async (operation, input) => ({
      ...view(),
      cards: [
        {
          id: 'result',
          title: '结果',
          text: (await run(operation, input)).text || '没有匹配内容',
        },
      ],
    }),
    tools: [
      {
        name: 'run',
        description,
        inputSchema: {
          type: 'object',
          properties: usesText
            ? { text: { type: 'string', maxLength: 24000 } }
            : {},
          required: usesText ? ['text'] : [],
          additionalProperties: false,
        },
        outputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            coderBlocks: { type: 'array', items: { type: 'object' } },
          },
          required: ['text'],
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: true,
          openWorldHint: recipe.type === 'feed' || Boolean(recipe.source),
        },
      },
    ],
    callTool: run,
  }
}
