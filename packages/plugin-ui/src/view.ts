import type {
  PluginAttachment,
  PluginField,
  PluginView,
} from '../../plugin-sdk/src/index'

/** 将时间转换为本地日期时间输入，不丢失用户设备的时区。
 * @param value 插件返回的 ISO 时间或本地输入。
 */
export function localDateTime(value: string) {
  const date = new Date(value)

  if (!Number.isFinite(date.getTime())) {
    return ''
  }
  const pad = (part: number) => String(part).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 从插件视图生成独立表单草稿，配置和会话输入互不覆盖。
 * @param fields 插件声明的输入字段。
 */
export function fieldValues(fields: PluginField[] = []) {
  return Object.fromEntries(
    fields.map((field) => [
      field.key,
      field.type === 'datetime'
        ? localDateTime(field.value || '')
        : field.type === 'switch'
          ? String(field.value === 'true')
          : field.value || '',
    ]),
  )
}

/** 判断关联开关是否已全部开启。
 * @param field 插件声明的字段。
 * @param values 当前表单值。
 */
export function fieldVisible(
  field: PluginField,
  values: Record<string, string>,
) {
  return (
    field.visibleWithSwitches?.every((key) => values[key] === 'true') ?? true
  )
}

/** 提交前验证必填项并将本地时间转换为绝对时间。
 * @param fields 插件声明的字段。
 * @param values 用户当前输入。
 */
export function formInput(
  fields: PluginField[],
  values: Record<string, string>,
) {
  const result: Record<string, string> = {}

  for (const field of fields) {
    const value = values[field.key] || ''

    if (field.required && fieldVisible(field, values) && !value.trim()) {
      throw new Error('请填写' + field.label)
    }

    if (field.type === 'datetime' && value) {
      const date = new Date(value)

      if (!Number.isFinite(date.getTime())) {
        throw new Error('请选择有效时间')
      }

      result[field.key] = date.toISOString()
    } else {
      result[field.key] = value
    }
  }

  return result
}

/** 确认附件展示数据可安全渲染。
 * @param value 插件返回的附件列表。
 * @param identity 是否必须带已登记的标识。
 */
function attachmentList(value: unknown, identity: boolean) {
  return (
    Array.isArray(value) &&
    value.length <= 8 &&
    value.every(
      (file) =>
        file &&
        typeof file.name === 'string' &&
        file.name.length <= 255 &&
        (!identity ||
          new RegExp('^[a-f0-9-]{36}$').test(
            (file as PluginAttachment).id || '',
          )),
    )
  )
}

/** 校验可移植视图的字段、操作和卡片。
 * @param view 当前视图或卡片的展开内容。
 * @param allowDisclosure 是否允许卡片展开一层内容。
 */
function invalidPortableView(
  view: Pick<PluginView, 'fields' | 'actions' | 'cards' | 'formLayout'>,
  allowDisclosure: boolean,
): boolean {
  return !!(
    (view.formLayout !== undefined && view.formLayout !== 'inline') ||
    (view.fields &&
      (!Array.isArray(view.fields) ||
        view.fields.length > 50 ||
        view.fields.some(
          (field) =>
            !field ||
            typeof field.key !== 'string' ||
            typeof field.label !== 'string' ||
            (field.placeholder !== undefined &&
              typeof field.placeholder !== 'string') ||
            !validSwitchReferences(
              field.visibleWithSwitches,
              field.key,
              view.fields,
            ) ||
            !validSwitchReferences(
              field.turnOffSwitches,
              field.key,
              view.fields,
            ) ||
            !['text', 'textarea', 'datetime', 'secret', 'switch'].includes(
              field.type,
            ),
        ))) ||
    (view.actions && !Array.isArray(view.actions)) ||
    (view.cards &&
      (!Array.isArray(view.cards) ||
        view.cards.some((card) => {
          if (
            !card ||
            (card.actionsAlign !== undefined &&
              !['end', 'heading'].includes(card.actionsAlign)) ||
            (card.files !== undefined && !attachmentList(card.files, false))
          ) {
            return true
          }
          const disclosure = card.disclosure

          if (disclosure === undefined) {
            return false
          }

          return (
            !allowDisclosure ||
            typeof disclosure?.action?.id !== 'string' ||
            typeof disclosure.action.label !== 'string' ||
            (disclosure.content !== undefined &&
              (!disclosure.content ||
                typeof disclosure.content !== 'object' ||
                Array.isArray(disclosure.content) ||
                invalidPortableView(disclosure.content, false)))
          )
        })))
  )
}

/** 校验可选的开关引用都指向同表单中的其他开关。
 * @param keys 字段引用的开关标识。
 * @param ownKey 当前字段标识。
 * @param fields 当前表单字段。
 */
function validSwitchReferences(
  keys: unknown,
  ownKey: string,
  fields?: PluginField[],
) {
  return (
    keys === undefined ||
    (Array.isArray(keys) &&
      keys.every(
        (key) =>
          typeof key === 'string' &&
          key !== ownKey &&
          fields?.some(
            (field) => field?.type === 'switch' && field.key === key,
          ),
      ))
  )
}

/** 校验动态视图边界，插件错误不能破坏主会话。
 * @param value 插件返回的视图描述。
 */
export function pluginView(value: unknown): PluginView {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof (value as PluginView).title !== 'string' ||
    JSON.stringify(value).length > 512000
  ) {
    throw new Error('插件视图无效或过大')
  }
  const view = value as PluginView

  if (
    invalidPortableView(view, true) ||
    (view.cardLayout !== undefined && view.cardLayout !== 'grid') ||
    (view.acceptAttachments !== undefined &&
      typeof view.acceptAttachments !== 'boolean') ||
    (view.composerDraftField !== undefined &&
      (typeof view.composerDraftField !== 'string' ||
        !view.fields?.some(
          (field) => field.key === view.composerDraftField,
        ))) ||
    (view.attachments !== undefined &&
      !attachmentList(view.attachments, true)) ||
    (view.html !== undefined && typeof view.html !== 'string')
  ) {
    throw new Error('插件视图格式不兼容')
  }

  return view
}

/** 为自定义视图生成受限文档，只开放具名插件操作消息。
 * @param html 插件提供的 HTML。
 * @param channel 当前视图独有的通信通道。
 */
export function frameDocument(html: string, channel: string) {
  const bridge = `(() => {
    const channel = ${JSON.stringify(channel)};
    let sequence = 0;
    const pending = new Map();
    window.coderPlugin = {
      invoke(action, input = {}) {
        return new Promise((resolve, reject) => {
          const id = ++sequence;
          const timer = setTimeout(() => { pending.delete(id); reject(new Error('插件操作超时')); }, 50000);
          pending.set(id, { resolve, reject, timer });
          parent.postMessage({ channel, kind: 'invoke', id, action, input }, '*');
        });
      },
      onState(callback) { window.coderPlugin.stateChanged = callback; }
    };
    addEventListener('message', (event) => {
      if (event.source !== parent || event.data?.channel !== channel) { return; }
      const message = event.data;
      if (message.kind === 'state') { window.coderPlugin.stateChanged?.(message.state); }
      if (message.kind === 'result') {
        const task = pending.get(message.id);
        if (task) { clearTimeout(task.timer); pending.delete(message.id); message.error ? task.reject(new Error(message.error)) : task.resolve(message.result); }
      }
    });
  })();`

  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'\">" +
    '<script>' +
    bridge +
    '</script></head><body>' +
    html +
    '</body></html>'
  )
}
