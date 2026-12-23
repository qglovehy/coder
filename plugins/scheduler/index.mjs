import { randomUUID } from 'node:crypto'

/** 提供独立定时发送业务和会话视图，不引用 CodeR 内部模块。
 * @param api 插件宿主提供的存储、事件和受控能力。
 */
export function createPlugin(api) {
  let jobs = api.load() || []

  /** 确认已保存的附件只有展示所需字段。
   * @param file 任务中的附件记录。
   */
  function validFile(file) {
    return (
      file &&
      new RegExp('^[a-f0-9-]{36}$').test(file.id) &&
      typeof file.name === 'string' &&
      file.name.trim() &&
      file.name.length <= 255 &&
      typeof file.mime === 'string' &&
      Number.isFinite(file.size) &&
      file.size > 0 &&
      file.size <= 20 * 1024 * 1024 &&
      (file.kind === 'image' || file.kind === 'file')
    )
  }

  if (
    !Array.isArray(jobs) ||
    jobs.some(
      (job) =>
        !job.id ||
        !job.context?.ticket ||
        !Number.isFinite(job.at) ||
        (job.attachments !== undefined &&
          (!Array.isArray(job.attachments) ||
            job.attachments.length > 8 ||
            job.attachments.some((file) => !validFile(file)) ||
            job.attachments.reduce((sum, file) => sum + file.size, 0) >
              50 * 1024 * 1024)),
    )
  ) {
    throw new Error('定时任务数据损坏，请恢复插件数据文件')
  }

  /** 先写盘再更新内存，保存失败不报告成功。
   * @param next 完整的下一版任务列表。
   */
  function save(next) {
    api.save(next)

    jobs = next

    api.changed()
  }

  const restored = jobs.map((job) =>
    job.status === 'error' && job.at <= Date.now()
      ? { ...job, status: 'scheduled', error: '' }
      : job,
  )

  if (JSON.stringify(restored) !== JSON.stringify(jobs)) {
    save(restored)
  }

  /** 按当前会话构造插件自己的表单和状态卡片。
   * @param context 宿主验证过的当前会话。
   * @param editing 可选的待编辑任务。
   */
  function view(context, editing) {
    const labels = {
      scheduled: '待发送',
      submitting: '正在加入队列',
      queued: '已加入会话队列',
      error: '待处理',
      cancelled: '已取消',
    }

    return {
      title: '定时发送',
      fields: context
        ? [
            {
              key: 'text',
              label: '消息',
              type: 'textarea',
              value: editing ? editing.text : context.draft || '',
            },
            {
              key: 'at',
              label: '发送时间',
              type: 'datetime',
              required: true,
              value: new Date(
                editing?.at || Date.now() + 3600000,
              ).toISOString(),
            },
          ]
        : [],
      acceptAttachments: Boolean(context),
      composerDraftField: context && !editing ? 'text' : undefined,
      attachments: editing?.attachments || [],
      actions: context
        ? [
            {
              id: editing ? 'update' : 'create',
              label: editing ? '保存修改' : '定时发送',
              input: editing ? { id: editing.id } : {},
            },
          ]
        : [],
      cards: jobs
        .filter(
          (job) =>
            context &&
            job.context.threadId === context.threadId &&
            job.context.projectId === context.projectId,
        )
        .sort((a, b) => a.at - b.at || a.createdAt - b.createdAt)
        .map((job) => ({
          id: job.id,
          title:
            job.text ||
            (job.attachments || []).map((file) => file.name).join('、') ||
            '附件',
          text: new Date(job.at).toISOString(),
          status: labels[job.status],
          error: job.error,
          files: (job.attachments || []).map((file) => ({ name: file.name })),
          actions:
            job.status === 'cancelled'
              ? [
                  { id: 'restore', label: '恢复', input: { id: job.id } },
                  { id: 'remove', label: '删除', input: { id: job.id } },
                ]
              : ['scheduled', 'error'].includes(job.status)
                ? [
                    { id: 'edit', label: '修改', input: { id: job.id } },
                    {
                      id: 'retry',
                      label: '立即发送',
                      input: { id: job.id },
                    },
                    { id: 'cancel', label: '取消', input: { id: job.id } },
                  ]
                : [],
        })),
    }
  }

  /** 只保留宿主校验后的附件元数据，拒绝路径和其他字段。
   * @param input 用户提交的表单字段。
   */
  function attachmentsFrom(input) {
    if (input.attachments === undefined) {
      if (input.attachmentIds !== undefined) {
        throw new Error('附件信息无效')
      }

      return []
    }

    if (
      !Array.isArray(input.attachments) ||
      input.attachments.length > 8 ||
      input.attachments.some((file) => !validFile(file)) ||
      input.attachments.reduce((sum, file) => sum + file.size, 0) >
        50 * 1024 * 1024
    ) {
      throw new Error('附件信息无效')
    }

    return input.attachments.map(({ id, name, size, mime, kind }) => ({
      id,
      name,
      size,
      mime,
      kind,
    }))
  }

  /** 比较两次提交的附件是否相同。
   * @param left 已保存的附件。
   * @param right 本次提交的附件。
   */
  function sameAttachments(left, right) {
    return (
      left.length === right.length &&
      left.every((file, index) => file.id === right[index].id)
    )
  }

  /** 验证消息、附件和时间。消息和附件至少有一项，时间必须在未来。
   * @param input 用户提交的表单字段。
   */
  function validate(input) {
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    const attachments = attachmentsFrom(input)
    const at = typeof input.at === 'string' ? Date.parse(input.at) : NaN

    if (
      (!text && !attachments.length) ||
      text.length > 50000 ||
      !Number.isFinite(at) ||
      at <= Date.now()
    ) {
      throw new Error('请输入消息或附件，并选择未来的发送时间')
    }

    return { text, at, attachments }
  }

  /** 将到期事件交给 Harness，稳定标识保证手动重试不重复入队。
   * @param job 当前任务。
   */
  async function dispatch(job) {
    save(
      jobs.map((entry) =>
        entry.id === job.id
          ? { ...entry, status: 'submitting', error: '' }
          : entry,
      ),
    )

    try {
      await api.request('conversation.enqueue', {
        ticket: job.context.ticket,
        id: job.id,
        text: job.text,
        ...((job.attachments || []).length
          ? { attachmentIds: job.attachments.map((file) => file.id) }
          : {}),
      })
    } catch (error) {
      save(
        jobs.map((entry) =>
          entry.id === job.id
            ? { ...entry, status: 'error', error: error.message }
            : entry,
        ),
      )

      return
    }

    save(
      jobs.map((entry) =>
        entry.id === job.id ? { ...entry, status: 'queued', error: '' } : entry,
      ),
    )
  }

  return {
    view,
    /** 处理插件视图操作，编辑和取消只能作用于当前会话。
     * @param action 表单或卡片上的操作。
     * @param input 操作参数。
     * @param context 宿主授权的会话。
     */
    async invoke(action, input, context) {
      if (!context?.ticket) {
        throw new Error('请先打开可编辑会话')
      }

      if (action === 'create') {
        const operationId =
          typeof input._coderOperationId === 'string' &&
          new RegExp('^[a-z0-9-]{1,80}$').test(input._coderOperationId)
            ? input._coderOperationId
            : randomUUID()
        const existing = jobs.find((job) => job.id === operationId)

        if (existing) {
          const values = validate(input)

          if (
            existing.context.threadId !== context.threadId ||
            existing.context.projectId !== context.projectId ||
            existing.text !== values.text ||
            existing.at !== values.at ||
            !sameAttachments(existing.attachments || [], values.attachments)
          ) {
            throw new Error('定时任务提交标识已被使用，请刷新后重试')
          }

          return { saved: true }
        }
        const values = validate(input)

        if (
          jobs.filter((job) =>
            ['scheduled', 'error', 'submitting'].includes(job.status),
          ).length >= 200
        ) {
          throw new Error('待处理定时任务已达 200 条，请先处理已有任务')
        }

        save([
          ...jobs,
          {
            id: operationId,
            ...values,
            context: { ...context, draft: undefined },
            createdAt: Date.now(),
            status: 'scheduled',
            error: '',
          },
        ])

        return { saved: true }
      }
      const job = jobs.find(
        (entry) =>
          entry.id === input.id &&
          entry.context.threadId === context.threadId &&
          entry.context.projectId === context.projectId,
      )

      if (!job) {
        throw new Error('定时任务已变化，请刷新后重试')
      }

      if (job.status === 'cancelled') {
        if (action === 'restore') {
          if (
            jobs.filter((entry) =>
              ['scheduled', 'error', 'submitting'].includes(entry.status),
            ).length >= 200
          ) {
            throw new Error('待处理定时任务已达 200 条，请先处理已有任务')
          }
          const missed = job.at <= Date.now()

          save(
            jobs.map((entry) =>
              entry.id === job.id
                ? {
                    ...entry,
                    status: missed ? 'error' : 'scheduled',
                    error: missed
                      ? '已错过发送时间，请修改时间或手动加入队列'
                      : '',
                  }
                : entry,
            ),
          )
        } else if (action === 'remove') {
          save(jobs.filter((entry) => entry.id !== job.id))
        } else {
          throw new Error('定时任务已变化，请刷新后重试')
        }

        return { saved: true }
      }

      if (!['scheduled', 'error'].includes(job.status)) {
        throw new Error('定时任务已变化，请刷新后重试')
      }

      if (action === 'edit') {
        return view(context, job)
      }

      if (action === 'update') {
        const values = validate(input)

        save(
          jobs.map((entry) =>
            entry.id === job.id
              ? {
                  ...entry,
                  ...values,
                  context: { ...context, draft: undefined },
                  status: 'scheduled',
                  error: '',
                }
              : entry,
          ),
        )
      } else if (action === 'cancel') {
        save(
          jobs.map((entry) =>
            entry.id === job.id
              ? { ...entry, status: 'cancelled', error: '' }
              : entry,
          ),
        )
      } else if (action === 'retry') {
        await dispatch(job)
      } else {
        throw new Error('不支持该定时任务操作')
      }

      return { saved: true }
    },
    /** 到期请求入队，启动后补发逾期任务；失败留待手动重试。
     * @param now 宿主当前时间。
     */
    async tick(now) {
      const due = jobs
        .filter(
          (job) =>
            job.status === 'submitting' ||
            (job.status === 'scheduled' && job.at <= now),
        )
        .sort((a, b) => a.at - b.at || a.createdAt - b.createdAt)

      for (const job of due) {
        await dispatch(job)
      }
    },
  }
}
