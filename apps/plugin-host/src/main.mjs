import {
  writeFileSync,
  readdirSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  cpSync,
  renameSync,
  rmSync,
  mkdirSync,
  mkdtempSync,
} from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { textTools, transform } from './text-tools.mjs'
import { feedSources } from './assistant-feed.mjs'
import {
  assistantPackage,
  assistantToolPrefix,
  loadAssistantInstance,
  registeredAssistantPackage,
  verifyAssistantSample,
} from './assistant-tools.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { readJson, saveJson } from './storage.mjs'
import { extractPlugin } from './archive.mjs'
import { secretCodec } from './secrets.mjs'

const directory = resolve(process.argv[2])
const builtin = resolve(process.argv[3])
const installed = join(directory, 'installed')
const statePath = join(directory, 'plugins.json')
const testedToolFolderPrefix = '.tested-tool-'
const instances = new Map()
const failures = new Map()
const pending = new Map()
const toolCalls = new Map()
const cancelledCalls = new Set()
let state = readJson(statePath, {})
let operation = Promise.resolve()
let ticking = false

mkdirSync(installed, { recursive: true })

/** 校验插件文件在所属目录内，不允许路径逃逸或链接。
 * @param root 插件根目录。
 * @param name 相对文件名。
 */
function pluginFile(root, name) {
  if (typeof name !== 'string' || !name || isAbsolute(name)) {
    throw new Error('插件文件路径无效')
  }
  const path = resolve(root, name)
  const rel = relative(realpathSync(root), realpathSync(path))

  if (
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    lstatSync(path).isSymbolicLink()
  ) {
    throw new Error('插件文件不能位于插件目录之外')
  }

  return path
}

/** 读取并校验插件声明，拒绝不兼容的协议和能力。
 * @param root 插件目录。
 */
function manifest(root) {
  const value = JSON.parse(
    readFileSync(pluginFile(root, 'plugin.json'), 'utf8'),
  )

  if (
    value.apiVersion !== 1 ||
    !new RegExp('^[a-z][a-z0-9-]{0,47}$').test(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 80 ||
    typeof value.version !== 'string' ||
    value.version.length > 40 ||
    !Array.isArray(value.capabilities) ||
    value.capabilities.some(
      (c) => c !== 'conversation.enqueue' && c !== 'conversation.start',
    ) ||
    (value.configFields &&
      (!Array.isArray(value.configFields) ||
        value.configFields.length > 30 ||
        value.configFields.some(
          (field) =>
            !new RegExp('^[a-zA-Z][\\w-]{0,47}$').test(field.key) ||
            typeof field.label !== 'string' ||
            !['text', 'textarea', 'secret'].includes(field.type),
        )))
  ) {
    throw new Error('插件声明无效或协议版本不兼容')
  }

  pluginFile(root, value.entry)

  return value
}

/** 获取可用插件目录；内置插件不能被同名外部插件覆盖。 */
function catalog() {
  const result = new Map()
  const publishedFolders = new Set(
    Object.values(state).map((plugin) => plugin.directory),
  )

  for (const [parent, isBuiltin] of [
    [builtin, true],
    [installed, false],
  ]) {
    for (const child of readdirSync(parent, { withFileTypes: true })) {
      const testedToolFolder =
        !isBuiltin &&
        child.name.startsWith(testedToolFolderPrefix) &&
        publishedFolders.has(child.name)

      if (
        !child.isDirectory() ||
        (child.name.startsWith('.') && !testedToolFolder)
      ) {
        continue
      }
      const root = join(parent, child.name)

      try {
        const value = manifest(root)
        const registered = state[value.id]?.directory

        if (
          (testedToolFolder && registered !== child.name) ||
          (!isBuiltin && registered !== undefined && registered !== child.name)
        ) {
          continue
        }

        if (!result.has(value.id)) {
          result.set(value.id, {
            manifest: value,
            root,
            folder: child.name,
            builtin: isBuiltin,
          })
        }
      } catch (error) {
        process.stderr.write(
          '插件 ' + child.name + ' 无法加载：' + error.message + '\n',
        )
      }
    }
  }

  return result
}

/** 向父进程发送受控能力请求，超时后不自动重复写操作。
 * @param pluginId 已启用插件。
 * @param capability 请求能力。
 * @param input 业务参数。
 */
function request(pluginId, capability, input) {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const timer = setTimeout(() => {
      pending.delete(id)

      reject(new Error('宿主响应超时，请核对执行状态后重试'))
    }, 30000)

    pending.set(id, { resolve, reject, timer })

    process.send?.({ kind: 'capability', id, pluginId, capability, input })
  })
}

/** 创建插件实例，数据目录和配置由宿主提供。
 * @param item 已验证的插件声明与目录。
 * @param digest 待切换的助手工具摘要，默认读取当前已登记版本。
 * @param testApi 验收实例使用的临时数据和模拟环境。
 */
async function createInstance(item, digest, testApi) {
  const id = item.manifest.id

  if (id.startsWith(assistantToolPrefix)) {
    return loadAssistantInstance(
      registeredAssistantPackage(item, digest ?? state[id]?.digest),
      readAssistantSource,
    )
  }

  const data = join(directory, 'data', id + '.json')
  const module = await import(
    pathToFileURL(pluginFile(item.root, item.manifest.entry)).href
  )

  if (typeof module.createPlugin !== 'function') {
    throw new Error('插件未导出 createPlugin')
  }
  const instance = await module.createPlugin(
    testApi ?? {
      config: { ...state[id]?.config },
      load: () => readJson(data, null),
      save: (value) => saveJson(data, value),
      changed: () => process.send?.({ kind: 'changed', pluginId: id }),
      ...secretCodec(directory, id),
      request: (capability, input) => {
        if (
          !state[id]?.enabled ||
          !item.manifest.capabilities.includes(capability) ||
          (capability === 'conversation.start' &&
            (!item.builtin || id !== 'mcp-connector'))
        ) {
          throw new Error('插件未启用或未声明该能力')
        }

        return request(id, capability, input)
      },
    },
  )

  if (!instance || typeof instance !== 'object') {
    throw new Error('插件实例无效')
  }

  if (
    instance.tools !== undefined &&
    (!Array.isArray(instance.tools) ||
      instance.tools.length > 2000 ||
      instance.tools.some(
        (tool) =>
          !tool ||
          typeof tool.name !== 'string' ||
          !new RegExp('^[a-zA-Z][\\w-]{0,63}$').test(tool.name) ||
          tool.name.includes('__') ||
          typeof tool.description !== 'string' ||
          tool.inputSchema?.type !== 'object',
      ) ||
      new Set(instance.tools.map((tool) => tool.name)).size !==
        instance.tools.length ||
      typeof instance.callTool !== 'function')
  ) {
    throw new Error('插件工具声明无效')
  }

  return instance
}

/** 注册成功启动的插件。
 * @param item 已验证的插件声明与目录。
 */
async function activate(item) {
  const id = item.manifest.id

  instances.set(id, await createInstance(item))

  failures.delete(id)
}

/** 停止插件并取消它正在运行的工具调用。
 * @param id 已安装的插件标识。
 */
async function stopPlugin(id) {
  for (const call of toolCalls.values()) {
    if (call.pluginId === id) {
      call.controller.abort()
    }
  }
  const instance = instances.get(id)

  instances.delete(id)

  await instance?.stop?.()
}

/** 清理已注销的插件目录。
 * @param root 插件宿主管理的版本目录。
 */
function cleanPlugin(root) {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch (error) {
    process.stderr.write('无法清理插件版本目录：' + error.message + '\n')
  }
}

/** 启动新版并切换已登记的版本，失败时恢复旧实例。
 * @param previous 当前安装的工具。
 * @param candidate 校验通过的新版声明。
 * @param staging 已复制的待安装目录。
 * @param configuration 原来的配置和启用状态。
 * @param update 已通过样本验证的助手工具版本信息。
 */
async function replacePlugin(
  previous,
  candidate,
  staging,
  configuration,
  update,
) {
  const id = candidate.id
  const folder = id + '-' + randomUUID()
  const root = join(installed, folder)
  const wasRunning = instances.has(id)
  const before = {
    ...state,
    [id]: { ...configuration, directory: previous.folder },
  }
  const next = {
    ...state,
    [id]: { ...configuration, ...update, directory: folder },
  }
  let instance

  // 先登记旧目录，进程中断后也只有已提交的版本可见。
  saveJson(statePath, before)

  state = before

  renameSync(staging, root)

  try {
    await stopPlugin(id)

    if (configuration.enabled) {
      instance = await createInstance(
        {
          manifest: candidate,
          root,
          builtin: false,
        },
        update?.digest,
      )
    }

    saveJson(statePath, next)
  } catch (error) {
    try {
      await instance?.stop?.()
    } catch (cause) {
      process.stderr.write('新版工具停止失败：' + cause.message + '\n')
    }

    cleanPlugin(root)

    if (wasRunning) {
      try {
        await activate(previous)
      } catch (cause) {
        failures.set(id, cause.message)

        throw new Error('新版工具更新失败，旧版重新启动失败：' + cause.message)
      }
    }

    throw new Error('新版工具更新失败，已保留旧版：' + error.message)
  }

  state = next

  failures.delete(id)

  if (instance) {
    instances.set(id, instance)
  }

  cleanPlugin(previous.root)

  process.send?.({ kind: 'changed', pluginId: id })
}

/** 只允许由宿主内置文本模板构成的插件参与自动执行。
 * @param op 从本机目录选择的操作。
 */
function textPackage(op) {
  if (typeof op !== 'string' || !Object.hasOwn(textTools, op)) {
    throw new Error('当前没有获准的工具处理这一步')
  }
  const id = 'r-text-' + op
  const manifest = {
    apiVersion: 1,
    id,
    name: textTools[op][0],
    entry: 'index.mjs',
    version: '1.0.0',
    capabilities: [],
  }
  const code = readFileSync(new URL('./text-tools.mjs', import.meta.url))
  const digest = createHash('sha256').update(code).digest('hex')

  return { id, manifest, code, digest }
}

/** 核查实际包、启用状态和可调用操作，拒绝同名替换。
 * @param item 宿主目录项。
 * @param pkg 当前受信模板。
 */
function verifyTextPlugin(item, pkg) {
  if (
    !item ||
    item.builtin ||
    JSON.stringify(item.manifest) !== JSON.stringify(pkg.manifest) ||
    !readFileSync(pluginFile(item.root, 'index.mjs')).equals(pkg.code)
  ) {
    throw new Error('工具来源或版本已变化，请在工具列表中核对')
  }
}

/** 返回已登记的助手工具和当前运行状态。
 * @param item 插件目录项。
 */
function assistantToolInfo(item) {
  const id = item.manifest.id
  const pkg = registeredAssistantPackage(item, state[id]?.digest)

  return {
    pluginId: id,
    version: pkg.manifest.version,
    digest: pkg.digest,
    name: pkg.spec.name,
    description: pkg.spec.description,
    input:
      pkg.spec.recipe.input ??
      (pkg.spec.recipe.type === 'feed' ? 'none' : 'text'),
    status: state[id].enabled
      ? instances.has(id)
        ? 'ready'
        : 'error'
      : 'disabled',
  }
}

/** 获取已启用且声明只读的外部工具，供小 R 选择。
 * @param name 宿主发布的完整工具名。
 */
function assistantSourceTool(name) {
  const [id, tool, extra] = name.split('__')

  if (
    extra !== undefined ||
    !state[id]?.enabled ||
    id.startsWith(assistantToolPrefix) ||
    id.startsWith('r-text-')
  ) {
    return undefined
  }

  const instance = instances.get(id)

  return instance?.tools?.find(
    (entry) =>
      entry.name === tool &&
      entry.annotations?.destructiveHint !== true &&
      (entry.annotations?.readOnlyHint === true ||
        (id === 'mcp-connector' && instance.assistantCanRead?.(tool))),
  )
}

/** 调用已授权连接中声明只读的工具，并把结果作为数据返回。
 * @param source 工具名称和固定参数。
 * @param signal 当前调用的取消信号。
 * @param display 是否优先返回 MCP 的文本内容给聊天界面。
 */
async function readAssistantSource(source, signal, display = false) {
  if (!assistantSourceTool(source.tool)) {
    throw new Error('来源工具不可用，请检查工具是否启用以及是否有读取权限')
  }

  signal?.throwIfAborted()
  const [id, name] = source.tool.split('__')
  const instance = instances.get(id)
  const deadline = AbortSignal.timeout(10000)
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  const result = await instance.callTool(name, source.arguments, {
    signal: requestSignal,
  })

  requestSignal.throwIfAborted()

  if (result?.isError) {
    const detail = Array.isArray(result.content)
      ? result.content.find(
          (entry) => entry?.type === 'text' && typeof entry.text === 'string',
        )?.text
      : undefined
    throw new Error(
      detail?.trim().slice(0, 160) || '来源工具读取失败，请检查连接和账号授权',
    )
  }
  const content =
    display && Array.isArray(result?.content)
      ? result.content
          .filter(
            (entry) => entry?.type === 'text' && typeof entry.text === 'string',
          )
          .map(({ text }) => text)
      : []
  const output = content.length
    ? content.join('\n\n')
    : typeof result?.text === 'string'
      ? result.text
      : JSON.stringify(
          display && result?.structuredContent
            ? result.structuredContent
            : (result ?? null),
        )

  if (Buffer.byteLength(output) > 1024 * 1024) {
    throw new Error('来源工具结果超过 1 MB')
  }

  if (display) {
    const blocks = result?.coderBlocks ?? result?.structuredContent?.coderBlocks

    return Array.isArray(blocks) && JSON.stringify(blocks).length <= 48000
      ? { text: output, coderBlocks: blocks }
      : { text: output }
  }

  return output
}

/** 只允许修改目录中仍启用且内容未变化的助手工具。
 * @param input 本轮目录中的工具标识和摘要。
 * @param plugins 当前插件目录。
 */
function editableAssistantTool(input, plugins) {
  const item = plugins.get(input.pluginId)

  if (
    !item ||
    !item.manifest.id.startsWith(assistantToolPrefix) ||
    process.argv.includes('--safe') ||
    !state[input.pluginId]?.enabled ||
    !instances.has(input.pluginId)
  ) {
    throw new Error('请先确认原工具存在并已启用')
  }
  const pkg = registeredAssistantPackage(item, state[input.pluginId].digest)

  if (pkg.digest !== input.digest) {
    throw new Error('原工具已发生变化，请核对最新版后重试')
  }

  return pkg
}

/** 安装已通过样本检查的定义，同一操作只发布一份。
 * @param input 申请创建的定义与样本。
 * @param plugins 宿主刚读到的插件目录。
 * @param previous 修改时已验证的旧包。
 */
async function publishAssistantTool(input, plugins, previous) {
  let pkg

  try {
    pkg = assistantPackage(
      input.definition,
      previous && {
        id: previous.id,
        version: previous.manifest.version.replace(new RegExp('\\d+$'), (n) =>
          String(Number(n) + 1),
        ),
      },
    )
  } catch (error) {
    if (input.validationFeedback === true) {
      return { validationError: error.message }
    }
    throw error
  }
  const { id } = pkg

  if (pkg.spec.recipe.type !== 'code') {
    throw new Error('新工具需要提供自定义代码和离线样本')
  }

  if (
    pkg.spec.recipe.source?.tool &&
    !assistantSourceTool(pkg.spec.recipe.source.tool)
  ) {
    throw new Error('请先启用可以读取所需数据的工具并完成授权')
  }

  if (process.argv.includes('--safe') || state[id]?.directory === '') {
    throw new Error('工具已删除或宿主处于恢复模式，请检查工具列表')
  }

  let item = plugins.get(id)
  const existing = state[id]

  const duplicate = Object.keys(state).find(
    (key) => key !== id && (state[key].recipeId ?? key) === pkg.recipeId,
  )

  if (duplicate) {
    const other = plugins.get(duplicate)

    if (!other || !state[duplicate].enabled) {
      throw new Error('已有同用途工具，请在工具列表中启用或修复')
    }

    if (previous) {
      throw new Error('修改后会与另一工具重复，已保留原工具')
    }
    const current = assistantToolInfo(other)

    if (current.status !== 'ready') {
      throw new Error('请先修复已有同用途工具')
    }

    return { ...current, created: false }
  }

  if (previous && previous.recipeId === pkg.recipeId) {
    const validationError = '生成的内容与原工具相同，请落实本次修改要求'

    if (input.validationFeedback === true) {
      return { validationError }
    }
    throw new Error(validationError)
  }

  if (existing && !previous) {
    if (existing.recipeId && existing.recipeId !== pkg.recipeId) {
      throw new Error('这份工具已升级，请打开现有版本或明确要修改的内容')
    }
    const current = item && assistantToolInfo(item)

    if (current?.status !== 'ready') {
      throw new Error('已有同用途工具，请在工具列表中启用或修复')
    }

    return { ...current, created: false }
  }

  // 只反馈安装前的离线验证错误。安装开始后即使通信中断，也不能自动重放。
  try {
    await verifyAssistantSample(pkg, input.sample)
  } catch (error) {
    if (input.validationFeedback === true) {
      return { validationError: error.message }
    }
    throw error
  }
  const instance = previous
    ? undefined
    : await loadAssistantInstance(pkg, readAssistantSource)
  const root = join(installed, '.candidate-' + randomUUID())

  if (previous || !item) {
    mkdirSync(root)

    try {
      writeFileSync(join(root, 'plugin.json'), JSON.stringify(pkg.manifest))

      for (const [file, contents] of Object.entries(pkg.files)) {
        writeFileSync(join(root, file), contents)
      }

      if (previous) {
        const candidate = manifest(root)

        registeredAssistantPackage({ manifest: candidate, root }, pkg.digest)

        await replacePlugin(item, candidate, root, existing, {
          digest: pkg.digest,
          recipeId: pkg.recipeId,
        })

        return {
          ...assistantToolInfo(catalog().get(id)),
          updated: true,
          created: false,
        }
      }

      await handle('install', { path: root }, true)

      item = catalog().get(id)
    } finally {
      cleanPlugin(root)
    }
  }

  registeredAssistantPackage(item, pkg.digest)
  const next = {
    ...state,
    [id]: {
      enabled: true,
      config: {},
      directory: item.folder,
      digest: pkg.digest,
    },
  }

  try {
    saveJson(statePath, next)
  } catch (error) {
    cleanPlugin(item.root)
    throw error
  }

  state = next

  instances.set(id, instance)

  process.send?.({ kind: 'changed', pluginId: id })

  return { ...assistantToolInfo(item), created: true }
}

/** 复制工具包并检查文件类型和大小，供手动导入和小R登记共同使用。
 * @param root 已定位的来源目录。
 * @param destination 宿主内尚未公开的目录。
 */
function copyPlugin(root, destination) {
  let total = 0
  let files = 0

  cpSync(root, destination, {
    recursive: true,
    filter: (path) => {
      const stat = lstatSync(path)

      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        throw new Error('插件包不能包含符号链接或特殊文件')
      }

      total += stat.isFile() ? stat.size : 0

      files++

      if (total > 20 * 1024 * 1024 || files > 2000) {
        throw new Error('插件包超过 20 MB 或 2000 个文件')
      }

      return true
    },
  })
}

const record = (value) =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** 通过实际插件入口试用样本，使用独立的凭据和数据文件。
 * @param item 从交付包读取的插件声明与目录。
 * @param run 是否还需要读取真实结果。
 */
async function checkTestedTool(item, run) {
  let definition

  try {
    definition = JSON.parse(
      readFileSync(pluginFile(item.root, 'coder-acceptance.json'), 'utf8'),
    )
  } catch {
    throw new Error('请在工具包中提交有效的 coder-acceptance.json')
  }

  if (
    !record(definition) ||
    typeof definition.tool !== 'string' ||
    !record(definition.arguments) ||
    !Object.hasOwn(definition, 'expected') ||
    (run &&
      (!record(definition.runArguments) ||
        JSON.stringify(definition.runArguments).length > 8000))
  ) {
    throw new Error(
      '验收文件需提供工具名、样本参数与预期结果。需要读取真实数据时还须提供本次读取参数',
    )
  }

  const temporary = mkdtempSync(join(directory, '.tool-acceptance-'))
  const data = join(temporary, 'data.json')
  const codec = secretCodec(temporary, item.manifest.id)
  const sealed = []
  let saves = 0
  let instance
  let stage = '工具未能在模拟环境启动'

  try {
    const sampleRoot = join(temporary, 'plugin')

    copyPlugin(item.root, sampleRoot)

    instance = await createInstance({ ...item, root: sampleRoot }, undefined, {
      testing: true,
      config: {},
      load: () => readJson(data, null),
      save: (value) => {
        saveJson(data, value)

        saves++
      },
      changed: () => {},
      ...codec,
      seal: (value) => {
        const ciphertext = codec.seal(value)

        sealed.push(ciphertext)

        return ciphertext
      },
      request: () => {
        throw new Error('验收实例只使用本地样本')
      },
    })
    const tool = instance.tools?.find(({ name }) => name === definition.tool)
    const readOnly =
      tool?.annotations?.readOnlyHint === true &&
      tool.annotations.destructiveHint !== true
    const call = async () =>
      instance.callTool(tool.name, definition.arguments, {
        signal: AbortSignal.timeout(10000),
      })

    stage = '验收文件中的工具不存在，或本次读取真实数据的工具未声明只读'

    if (!tool || (run && !readOnly)) {
      throw new Error()
    }

    const requiresAccount = typeof instance.authorizationRequired === 'function'

    stage = '账号工具须声明授权状态并提供模拟授权步骤'

    if (requiresAccount !== Object.hasOwn(definition, 'authorization')) {
      throw new Error()
    }

    if (requiresAccount) {
      const auth = definition.authorization
      const view = await instance.view?.()

      stage = '未授权时须显示可提交的密码字段，并在调用时拒绝访问'

      if (
        !record(auth) ||
        !record(auth.input) ||
        !view?.actions?.some(
          ({ id, submitForm }) => id === auth.action && submitForm !== false,
        ) ||
        (await instance.authorizationRequired()) !== true
      ) {
        throw new Error()
      }
      const secrets = view.fields?.filter(({ type }) => type === 'secret') ?? []
      const values = secrets.map(({ key }) => auth.input[key])

      if (
        !values.length ||
        !values.every((value) => typeof value === 'string' && value.trim())
      ) {
        throw new Error()
      }
      const blocked = await call().then(
        (result) => result?.isError === true,
        () => true,
      )

      if (!blocked) {
        throw new Error()
      }

      stage = '模拟授权未成功，或凭据未通过宿主加密保存'
      const reply = await instance.invoke(auth.action, auth.input)
      const persisted = JSON.stringify(readJson(data, null))
      const visible = JSON.stringify([reply, await instance.view?.()])

      const storedValues = sealed
        .filter((ciphertext) => persisted.includes(ciphertext))
        .map((ciphertext) => JSON.stringify(codec.unseal(ciphertext)))

      if (
        (await instance.authorizationRequired()) !== false ||
        values.some((value) => {
          const quoted = JSON.stringify(value)

          return (
            persisted.includes(quoted) ||
            visible.includes(quoted) ||
            !storedValues.some((stored) => stored.includes(quoted))
          )
        })
      ) {
        throw new Error()
      }
    }

    stage = '实际调用结果与样本预期不符，或只读调用修改了数据'
    const before = saves
    const actual = await call()

    if (
      actual?.isError ||
      !isDeepStrictEqual(actual, definition.expected) ||
      (readOnly && before !== saves)
    ) {
      throw new Error()
    }

    return {
      requiresAccount,
      ...(run && { tool: definition.tool, arguments: definition.runArguments }),
    }
  } catch {
    throw new Error(stage)
  } finally {
    try {
      await instance?.stop?.()
    } finally {
      cleanPlugin(temporary)
    }
  }
}

/** 在工具启动成功且具备调用入口后，一次保存登记和启用状态。
 * @param input 小R已验收的任务和项目目录。
 * @param plugins 当前工具目录。
 */
async function publishTestedTool(input, plugins) {
  const { projectPath, taskId, acceptance, run } = input

  if (
    typeof taskId !== 'string' ||
    !new RegExp('^[a-zA-Z0-9_-]{8,80}$').test(taskId) ||
    typeof projectPath !== 'string' ||
    !isAbsolute(projectPath)
  ) {
    throw new Error('工具任务或项目目录无效')
  }

  const existing = Object.entries(state).find(
    ([, entry]) => entry.testedToolTask === taskId,
  )

  if (existing) {
    const [id, entry] = existing
    const item = plugins.get(id)

    if (item && entry.enabled && instances.get(id)?.tools?.length) {
      if (!acceptance) {
        return item.manifest.name
      }

      if (entry.acceptance && (!run || entry.acceptance.tool)) {
        return {
          pluginId: id,
          name: item.manifest.name,
          needsAuthorization: entry.acceptance.requiresAccount,
        }
      }
    }

    throw new Error('这项任务已登记过，请在工具列表中检查当前状态')
  }

  if (process.argv.includes('--safe')) {
    throw new Error('插件服务处于恢复模式，请检查工具列表')
  }

  let source = realpathSync(projectPath)

  for (const name of ['.coder', 'tools', taskId]) {
    source = join(source, name)
    const stat = lstatSync(source, { throwIfNoEntry: false })

    if (!stat?.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('未找到有效的工具包目录 .coder/tools/' + taskId)
    }
  }

  const folder = testedToolFolderPrefix + randomUUID()
  const root = join(installed, folder)
  let instance
  let value
  let unregisteredData
  let checked

  try {
    copyPlugin(source, root)

    value = manifest(root)
    const id = value.id
    const dataPath = join(directory, 'data', id + '.json')

    if (
      id.startsWith(assistantToolPrefix) ||
      plugins.has(id) ||
      Object.hasOwn(state, id) ||
      existsSync(dataPath)
    ) {
      throw new Error('工具标识已被占用，请为新工具使用独立标识')
    }

    if (
      value.configFields?.some(
        (field) => field.required || field.type === 'secret',
      )
    ) {
      throw new Error(
        '新工具须在未授权时正常启动，凭据请通过工具自己的界面加密保存',
      )
    }

    unregisteredData = dataPath

    if (acceptance) {
      checked = await checkTestedTool(
        { manifest: value, root, builtin: false },
        run,
      )
    }

    instance = await createInstance({ manifest: value, root, builtin: false })

    if (!instance.tools?.length) {
      throw new Error('工具包没有提供可调用的工具')
    }

    if (
      checked?.requiresAccount &&
      (await instance.authorizationRequired?.()) !== true
    ) {
      throw new Error('正式工具启动时未要求用户授权')
    }

    const next = {
      ...state,
      [id]: {
        enabled: true,
        config: {},
        directory: folder,
        testedToolTask: taskId,
        ...(checked && { acceptance: checked }),
      },
    }

    saveJson(statePath, next)

    state = next
  } catch (error) {
    try {
      await instance?.stop?.()
    } catch {
      process.stderr.write('工具验收失败后无法释放插件资源\n')
    } finally {
      cleanPlugin(root)

      if (unregisteredData) {
        cleanPlugin(unregisteredData)
      }
    }

    throw error
  }

  instances.set(value.id, instance)

  process.send?.({ kind: 'changed', pluginId: value.id })

  return checked
    ? {
        pluginId: value.id,
        name: value.name,
        needsAuthorization: checked.requiresAccount,
      }
    : value.name
}

/** 执行串行化管理及业务操作，不将插件内部配置返回界面。
 * @param action 宿主协议动作。
 * @param input 经过 JSON 传输的参数。
 * @param generated 仅用于宿主安装已验证的助手工具。
 */
async function handle(action, input, generated = false) {
  const plugins = catalog()

  if (action === 'assistant.publishTestedTool') {
    return publishTestedTool(input, plugins)
  }

  if (action === 'assistant.useTestedTool') {
    const entry = Object.entries(state).find(
      ([, value]) => value.testedToolTask === input.taskId,
    )
    const [id, settings] = entry ?? []
    const instance = instances.get(id)
    const item = plugins.get(id)

    if (!item || !instance || !settings.enabled || !settings.acceptance?.tool) {
      throw new Error('已验收的工具不可用，请检查工具是否启用')
    }
    const tool = {
      pluginId: id,
      name: item.manifest.name,
      needsAuthorization: false,
    }

    if (settings.acceptance.requiresAccount) {
      const pending = await instance.authorizationRequired?.()

      if (pending !== false) {
        return { ...tool, needsAuthorization: true }
      }
    }

    const result = await readAssistantSource(
      {
        tool: id + '__' + settings.acceptance.tool,
        arguments: settings.acceptance.arguments,
      },
      undefined,
      true,
    ).catch(() => {
      throw new Error('已授权工具读取失败，请检查连接和账号权限后继续')
    })

    if (!result.text.trim() || result.text.length > 24000) {
      throw new Error('工具未返回可展示的结果，请检查查询范围')
    }

    return { ...tool, text: result.text }
  }

  if (action === 'assistant.toolCatalog') {
    const tools = []

    for (const item of plugins.values()) {
      if (
        item.manifest.id.startsWith(assistantToolPrefix) &&
        state[item.manifest.id]?.digest
      ) {
        try {
          tools.push(assistantToolInfo(item))
        } catch {
          tools.push({
            pluginId: item.manifest.id,
            name: item.manifest.name,
            status: 'error',
          })
        }
      }
    }

    const readTools = [...instances.entries()].flatMap(([id, instance]) =>
      (instance.tools ?? []).flatMap((tool) => {
        const name = id + '__' + tool.name

        return assistantSourceTool(name)
          ? [
              {
                name,
                description: tool.description,
                inputSchema: tool.inputSchema,
              },
            ]
          : []
      }),
    )

    return { sources: feedSources, tools, readTools }
  }

  if (action === 'assistant.createTool') {
    return publishAssistantTool(input, plugins)
  }

  if (action === 'assistant.toolDefinition') {
    return editableAssistantTool(input, plugins).spec
  }

  if (action === 'assistant.updateTool') {
    return publishAssistantTool(
      input,
      plugins,
      editableAssistantTool(input, plugins),
    )
  }

  if (action === 'assistant.readTool') {
    if (
      typeof input.tool !== 'string' ||
      !input.arguments ||
      typeof input.arguments !== 'object' ||
      Array.isArray(input.arguments) ||
      JSON.stringify(input.arguments).length > 8000
    ) {
      throw new Error('来源工具参数无效')
    }
    const result = await readAssistantSource(input, undefined, true)

    if (result.text.length > 24000) {
      throw new Error('来源工具结果过长，请缩小查询范围')
    }

    return result
  }

  if (action === 'assistant.runTool') {
    if (
      typeof input.pluginId !== 'string' ||
      !input.pluginId.startsWith(assistantToolPrefix) ||
      !plugins.has(input.pluginId)
    ) {
      throw new Error('工具不存在或已删除')
    }
    const tool = assistantToolInfo(plugins.get(input.pluginId))

    if (tool.status !== 'ready') {
      throw new Error('请在工具列表中启用或修复该工具')
    }
    const result = await handle('tool.call', {
      name: tool.pluginId + '__run',
      arguments: input.arguments,
    })

    if (typeof result?.text !== 'string' || result.text.length > 24000) {
      throw new Error('工具结果未通过核对')
    }

    return { ...tool, text: result.text, coderBlocks: result.coderBlocks }
  }

  if (action === 'assistant.catalog') {
    return Object.entries(textTools).map(([op, [name, , , arg]]) => {
      const id = 'r-text-' + op

      return {
        op,
        name,
        parameter: Boolean(arg),
        status: plugins.has(id)
          ? state[id]?.enabled
            ? instances.has(id)
              ? 'ready'
              : 'error'
            : 'disabled'
          : state[id]?.directory === ''
            ? 'removed'
            : 'available',
      }
    })
  }

  if (
    ['assistant.prepare', 'assistant.run', 'assistant.repair'].includes(action)
  ) {
    const op = input.op
    const pkg = textPackage(op)
    const { id, manifest, code, digest } = pkg
    let item = plugins.get(id)
    let created = false

    if (!item && action === 'assistant.prepare') {
      if (state[id] || process.argv.includes('--safe')) {
        throw new Error('工具已删除或宿主处于恢复模式，请手动检查')
      }
      const root = join(installed, '.candidate-' + randomUUID())

      mkdirSync(root)

      try {
        writeFileSync(join(root, 'plugin.json'), JSON.stringify(manifest))

        writeFileSync(join(root, 'index.mjs'), code)
        const [, text, expected, arg] = textTools[op]

        if (transform(op, { text, arg }).text !== expected) {
          throw new Error('样本验证失败')
        }

        await handle('install', { path: root })

        item = catalog().get(id)

        verifyTextPlugin(item, pkg)

        await handle('enable', { pluginId: id, enabled: true })

        created = true
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }

    verifyTextPlugin(item, pkg)
    const name = id + '__run'

    if (action === 'assistant.repair') {
      if (
        !state[id]?.enabled ||
        process.argv.includes('--safe') ||
        digest !== input.digest
      ) {
        throw new Error('不可自动恢复，请检查工具版本及启用状态')
      }
      const candidate = await createInstance(item)
      const [, text, expected, arg] = textTools[op]
      const sample = await candidate.callTool(
        'run',
        { text, arg },
        { signal: new AbortController().signal },
      )

      if (sample?.text !== expected) {
        throw new Error('工具自检未通过')
      }

      instances.set(id, candidate)

      failures.delete(id)

      process.send?.({ kind: 'changed', pluginId: id })

      return { pluginId: id, version: item.manifest.version, digest }
    }

    if (
      !state[id]?.enabled ||
      !instances.get(id)?.tools?.some((t) => t.name === 'run')
    ) {
      throw new Error('请在工具列表中启用或修复该工具')
    }
    const evidence = {
      pluginId: id,
      name,
      version: item.manifest.version,
      digest,
    }

    if (action === 'assistant.prepare') {
      if (created) {
        const [, text, expected, arg] = textTools[op]

        try {
          const result = await handle('tool.call', {
            name,
            arguments: { text, arg },
          })

          if (result?.text !== expected) {
            throw new Error('工具试运行未通过')
          }
        } catch (error) {
          await handle('enable', { pluginId: id, enabled: false })
          throw error
        }
      }

      return { ...evidence, created }
    }
    const expected = transform(op, input.arguments)
    let result

    try {
      result = await handle('tool.call', {
        name,
        arguments: input.arguments,
        requestId: input.requestId,
      })
    } catch {
      throw new Error('工具实例异常')
    }

    if (result?.text !== expected.text) {
      throw new Error('结果未通过核对')
    }

    return { ...evidence, text: result.text }
  }

  if (action === 'list') {
    return [...plugins.values()].map((item) => ({
      manifest: item.manifest,
      builtin: item.builtin,
      ...((state[item.manifest.id]?.testedToolTask ||
        (item.manifest.id.startsWith(assistantToolPrefix) &&
          state[item.manifest.id]?.digest)) && { standalone: true }),
      enabled: state[item.manifest.id]?.enabled === true,
      configured: Object.keys(state[item.manifest.id]?.config || {}),
      status: failures.has(item.manifest.id)
        ? 'error'
        : instances.has(item.manifest.id)
          ? 'ready'
          : 'disabled',
      error: failures.get(item.manifest.id),
    }))
  }

  if (action === 'install') {
    if (typeof input.archive === 'string' && isAbsolute(input.archive)) {
      const unpacked = join(installed, '.unpack-' + randomUUID())

      try {
        const root = await extractPlugin(input.archive, unpacked)

        return await handle('install', { path: root })
      } finally {
        rmSync(unpacked, { recursive: true, force: true })
      }
    }

    if (typeof input.path !== 'string' || !isAbsolute(input.path)) {
      throw new Error('请输入电脑上的插件绝对目录')
    }
    const root = realpathSync(input.path)
    const value = manifest(root)
    const id = value.id

    if (id.startsWith(assistantToolPrefix) && !generated) {
      throw new Error('小R创建的工具由助手验证和登记')
    }
    const previous = plugins.get(id)

    if (previous?.builtin) {
      throw new Error('内置工具随 CodeR 更新')
    }

    if (previous?.manifest.version === value.version) {
      throw new Error('该版本已存在')
    }
    const configuration = state[id] ?? { enabled: false, config: {} }

    if (
      configuration.enabled &&
      value.configFields?.some(
        (field) => field.required && !configuration.config[field.key]?.trim(),
      )
    ) {
      throw new Error('新版工具需要补充必填配置，旧版已保留')
    }
    const staging = join(installed, '.install-' + randomUUID())

    try {
      copyPlugin(root, staging)

      const candidate = manifest(staging)

      if (candidate.id !== id || candidate.version !== value.version) {
        throw new Error('插件包内容在导入期间已变更，请重试')
      }

      if (previous) {
        await replacePlugin(previous, candidate, staging, configuration)
      } else {
        const folder = id + '-' + randomUUID()
        const destination = join(installed, folder)

        renameSync(staging, destination)

        if (configuration.directory !== undefined) {
          const next = {
            ...state,
            [id]: { ...configuration, directory: folder },
          }

          try {
            saveJson(statePath, next)
          } catch (error) {
            cleanPlugin(destination)

            throw error
          }

          state = next
        }
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }

    return handle('list', {})
  }

  if (action === 'tools') {
    return [...instances.entries()]
      .filter(([id]) => state[id]?.enabled)
      .flatMap(([id, instance]) =>
        (instance.tools || []).map((tool) => ({
          ...tool,
          name: id + '__' + tool.name,
        })),
      )
  }

  if (action === 'tool.call') {
    const [id, tool] = String(input.name).split('__')
    const instance = instances.get(id)

    if (
      !state[id]?.enabled ||
      !instance?.tools?.some((entry) => entry.name === tool) ||
      !instance.callTool
    ) {
      throw new Error('插件工具不可用')
    }

    const requestId = input.requestId || randomUUID()

    if (cancelledCalls.delete(requestId)) {
      throw new Error('工具请求已取消')
    }

    if (toolCalls.has(requestId)) {
      throw new Error('工具请求标识重复')
    }
    const controller = new AbortController()

    toolCalls.set(requestId, { controller, pluginId: id })

    try {
      const result = await instance.callTool(tool, input.arguments || {}, {
        signal: controller.signal,
      })

      return instance.toolResultFormat === 'mcp'
        ? { _coderMcpResult: result }
        : result
    } finally {
      toolCalls.delete(requestId)
    }
  }
  const item = plugins.get(input.pluginId)

  if (!item) {
    throw new Error('插件不存在或已移除')
  }
  const id = item.manifest.id

  if (action === 'enable' || action === 'configure') {
    const previous = state[id] || { enabled: false, config: {} }
    let config = previous.config

    if (action === 'configure') {
      config = { ...config }

      for (const field of item.manifest.configFields || []) {
        const value = input.config?.[field.key]

        if (value !== undefined) {
          if (typeof value !== 'string' || value.length > 8192) {
            throw new Error('插件配置无效')
          }

          config[field.key] = value
        }
      }
    }
    const enabled = action === 'enable' ? input.enabled : previous.enabled

    if (typeof enabled !== 'boolean') {
      throw new Error('插件启用状态无效')
    }

    if (
      enabled &&
      item.manifest.configFields?.some(
        (field) => field.required && !config[field.key]?.trim(),
      )
    ) {
      throw new Error('请先填写插件必需配置')
    }
    const next = { ...state, [id]: { ...previous, enabled, config } }

    saveJson(statePath, next)

    state = next

    failures.delete(id)

    try {
      await stopPlugin(id)
    } catch (error) {
      failures.set(id, '插件资源释放失败：' + error.message)

      throw error
    }

    if (enabled) {
      try {
        await activate(item)
      } catch (error) {
        failures.set(id, error.message)
      }
    }

    process.send?.({ kind: 'changed', pluginId: id })

    return handle('list', {})
  }

  if (action === 'remove') {
    if (item.builtin || state[id]?.enabled) {
      throw new Error('内置插件不能移除，外部插件须先停用')
    }
    const next = { ...state }

    if (
      state[id]?.directory ||
      id.startsWith('r-text-') ||
      id.startsWith(assistantToolPrefix)
    ) {
      next[id] = {
        enabled: false,
        config: {},
        directory: '',
        ...(state[id]?.recipeId && { recipeId: state[id].recipeId }),
        ...(state[id]?.testedToolTask && {
          testedToolTask: state[id].testedToolTask,
        }),
      }
    } else {
      delete next[id]
    }

    saveJson(statePath, next)

    state = next

    rmSync(item.root, { recursive: true, force: true })

    return handle('list', {})
  }
  const instance = instances.get(id)

  if (!state[id]?.enabled || !instance) {
    throw new Error(failures.get(id) || '插件未启用')
  }

  if (action === 'view') {
    return instance.view
      ? instance.view(input.context)
      : { title: item.manifest.name }
  }

  if (action === 'invoke' && typeof instance.invoke === 'function') {
    return instance.invoke(input.action, input.input || {}, input.context)
  }

  throw new Error('插件不支持该操作')
}

/** 正常关闭时释放连接与子进程，避免正在等待的 stdio 服务遗留。 */
async function shutdown() {
  for (const call of toolCalls.values()) {
    call.controller.abort()
  }

  await Promise.allSettled(
    [...instances.values()].map((instance) => instance.stop?.()),
  )

  process.exit(0)
}

process.on('message', (message) => {
  if (message.action === 'shutdown') {
    void shutdown()

    return
  }

  if (message.action === 'tool.cancel') {
    const call = toolCalls.get(message.input?.requestId)

    if (call) {
      call.controller.abort()
    } else if (typeof message.input?.requestId === 'string') {
      if (cancelledCalls.size >= 1000) {
        cancelledCalls.delete(cancelledCalls.values().next().value)
      }

      cancelledCalls.add(message.input.requestId)
    }

    process.send?.({ kind: 'result', id: message.id, result: {} })

    return
  }

  if (message.kind === 'capability.result') {
    const task = pending.get(message.id)

    if (task) {
      clearTimeout(task.timer)

      pending.delete(message.id)

      if (message.error) {
        task.reject(new Error(message.error))
      } else {
        task.resolve(message.result)
      }
    }

    return
  }

  const concurrent =
    message.action === 'assistant.run' ||
    message.action === 'assistant.readTool' ||
    message.action === 'assistant.runTool' ||
    (message.action === 'tool.call' &&
      instances.get(String(message.input?.name).split('__')[0])
        ?.concurrentTools === true)
  const task = operation.then(async () => {
    try {
      const result = await handle(message.action, message.input || {})

      process.send?.({ kind: 'result', id: message.id, result })
    } catch (error) {
      process.send?.({ kind: 'result', id: message.id, error: error.message })
    }
  })

  if (!concurrent) {
    operation = task
  }
})

process.on('disconnect', () => {
  void shutdown()
})

for (const item of catalog().values()) {
  if (state[item.manifest.id]?.enabled) {
    if (process.argv.includes('--safe')) {
      failures.set(
        item.manifest.id,
        '插件服务曾异常退出，请重新启用需要使用的插件',
      )

      continue
    }

    try {
      await activate(item)
    } catch (error) {
      failures.set(item.manifest.id, error.message)
    }
  }
}

const interval = setInterval(() => {
  if (ticking) {
    return
  }

  ticking = true

  operation = operation
    .then(async () => {
      for (const [id, instance] of instances) {
        try {
          await instance.tick?.(Date.now())
        } catch (error) {
          failures.set(id, error.message)

          process.send?.({ kind: 'changed', pluginId: id })
        }
      }
    })
    .finally(() => {
      ticking = false
    })
}, 1000)

interval.unref()

process.send?.({ kind: 'ready' })
