import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { RagIndex } from '@coder/rag'
import type { KnowledgeRetrievalActivity } from '@coder/protocol/knowledgeEmbedding'
import { KnowledgeEmbedding } from '../src/services/KnowledgeEmbedding'
import { PersonalKnowledge } from '../src/services/PersonalKnowledge'

const documents = [
  [
    'zhiheng-business',
    '知衡商业模型',
    '面向小企业按席位订阅，先按月收费。主要开支是部署、模型推理费和售后人力。付费客户稳定增长且毛利覆盖固定支出后才能盈利。',
  ],
  [
    'zhiheng-search',
    '知衡资料检索设计',
    '导入合同后按章节切段，建立本地向量索引。搜索返回匹配原文和页码，删除文件时同步删除索引。',
  ],
  [
    'zhiheng-login',
    '知衡账号与权限',
    '企业管理员可以邀请成员，离职时撤销访问权限。普通成员只能访问被分配的资料。',
  ],
  [
    'shuqiao-business',
    '数桥商业计划',
    '为商家提供报表托管，按交易笔数收服务费。回款后扣除短信、账单和存储成本，才能计算利润。',
  ],
  [
    'shuqiao-reconcile',
    '数桥账单对账操作',
    '先导出平台流水和银行明细，再逐笔核对到账金额。遇到差额先查手续费，再检查漏记。',
  ],
  [
    'shuqiao-retry',
    '数桥同步失败处理',
    '定时同步中断后从上次成功的游标恢复。重试前检查网络和任务记录，同一批次不会重复入账。',
  ],
  [
    'yunfan-pricing',
    '云帆付费套餐',
    '提供基础版和企业版。企业版按年付费并包含专属运维支持，基础版按月结算。',
  ],
  [
    'yunfan-backup',
    '云帆备份与恢复',
    '每天凌晨生成增量备份，每周日做全量备份。恢复时先导入全量备份，再依次重放增量记录。',
  ],
  [
    'glass',
    '毛玻璃的光学原理与网页实现｜GlassStudio 源码分析',
    '仍需浏览器实测。记录 WebGL 路径和 CSS 回退是否能切换。强制颜色下检查页面对比度和键盘焦点。',
  ],
  [
    'project-review',
    '评测一下这个项目 功能 代码等等方面 给这个项目下个定义',
    '提问\n\n回答\n\n产品的功能跨度很大，包含编程、知识管理、桌宠和系统控制。',
  ],
  [
    'books',
    '钟与云',
    '现在创业是不是一个好时机？可以调查有多少人已经在做，可能的收益有多高。',
  ],
  [
    'delivery',
    '设备签收和验收',
    '仓库收到设备后核对外箱及序列号，拍照记录破损。确认型号和数量后交给使用部门验收。',
  ],
  [
    'leave',
    '员工休假申请',
    '年假由直属主管审批，员工填写休假起止时间并安排同事交接。',
  ],
  [
    'invoice',
    '发票归档操作',
    '财务在月末核对全部电子发票，把文件和记账凭证一起留档，供稽核人员抽查。',
  ],
  [
    'gateway',
    '网关 E503 故障手册',
    '出现 E503 时重启工作进程，再检查服务探针和恢复日志。',
  ],
  [
    'gateway-other',
    '网关 E502 故障手册',
    '出现 E502 时核对上游地址和连接配置。',
  ],
  [
    'return',
    '客户退货政策',
    '签收后七天内可以申请退回未拆封商品。审核通过后按原支付方式退款。',
  ],
] as const

const questions = [
  ['分析 知衡 是否能盈利', 'zhiheng-business'],
  ['知衡靠什么赚钱？', 'zhiheng-business'],
  ['知衡的固定开销都有哪些？', 'zhiheng-business'],
  ['知衡导入合同后怎么找对应页？', 'zhiheng-search'],
  ['知衡删除文档时会处理索引吗？', 'zhiheng-search'],
  ['知衡员工离职怎样收回权限？', 'zhiheng-login'],
  ['数桥利润怎么计算？', 'shuqiao-business'],
  ['数桥靠哪种方式向商家收费？', 'shuqiao-business'],
  ['数桥平台和银行的流水怎么对？', 'shuqiao-reconcile'],
  ['数桥任务断开后从哪接着跑？', 'shuqiao-retry'],
  ['云帆有哪些套餐？', 'yunfan-pricing'],
  ['云帆企业版多久结一次账？', 'yunfan-pricing'],
  ['云帆数据丢了怎么恢复？', 'yunfan-backup'],
  ['毛玻璃网页里 WebGL 路径怎么验证？', 'glass'],
  ['设备到货时怎么检查是否破损？', 'delivery'],
  ['想休年假找谁批准？', 'leave'],
  ['电子发票月末怎么存档？', 'invoice'],
  ['Ｅ５０３ 应该怎么处理？', 'gateway'],
  ['商品到手后多久还能申请退货？', 'return'],
  ['E502 要检查哪些配置？', 'gateway-other'],
  ['青禾项目靠什么赚钱？', null],
  ['知衡是否支持指纹登录？', null],
  ['怎么给咖啡机做除垢保养？', null],
  ['网关 E504 如何恢复？', null],
  ['知衡下个月股票行情如何？', null],
] as const

const modelDirectory = process.env.CODER_RAG_EVAL_MODEL_DIR

test(
  'local RAG finds the expected first source and reports missing evidence',
  { skip: !modelDirectory, timeout: 90_000 },
  async (t) => {
    const embedding = new KnowledgeEmbedding(modelDirectory)

    assert.ok(
      embedding.revision,
      'Set CODER_RAG_EVAL_MODEL_DIR to the installed embedding-models directory',
    )
    const directory = mkdtempSync(join(tmpdir(), 'coder-rag-quality-'))
    const index = new RagIndex(
      {
        directory: () => directory,
        async *documents() {
          for (const [id, title, text] of documents) {
            yield {
              id,
              title,
              text,
              kind: 'document',
              date: '2026-12-01',
              category: 'notes',
            }
          }
        },
      },
      embedding,
    )

    t.after(async () => {
      await index.close()

      rmSync(directory, { recursive: true, force: true })
    })

    await index.refresh()

    let firstMatches = 0
    let positive = 0
    let emptyMatches = 0
    let negative = 0

    for (const [question, expected] of questions) {
      const hits = await index.retrieve(question)

      assert.ok(hits, 'The isolated index must be ready before evaluation')
      const first = hits[0]?.id ?? null

      if (expected) {
        positive++

        firstMatches += Number(first === expected)
      } else {
        negative++

        emptyMatches += Number(hits.length === 0)
      }

      if (first !== expected) {
        t.diagnostic(
          `${question} => ${hits.map(({ id }) => id).join(', ') || 'empty'} (expected ${expected ?? 'empty'})`,
        )
      }
    }

    t.diagnostic(
      `First citation: ${firstMatches}/${positive}. Correctly empty: ${emptyMatches}/${negative}.`,
    )

    assert.ok(
      firstMatches / positive >= 0.9,
      'At least 90% of answerable questions must cite the right document first',
    )

    assert.equal(
      emptyMatches,
      negative,
      'Questions without evidence should return no citation',
    )

    const libraryDirectory = mkdtempSync(join(tmpdir(), 'coder-rag-library-'))

    t.after(() => rmSync(libraryDirectory, { recursive: true, force: true }))
    const modelCalls: string[] = []
    const modelInstructions: string[] = []
    const modelEfforts: (string | undefined)[] = []
    const models = {
      list: () => [
        { id: 'local-model', label: '本机模型' },
        {
          id: 'remote-model',
          label: '线上模型',
          efforts: ['low', 'high'],
          defaultEffort: 'high',
        },
      ],
      destination: (id: string) => ({ label: id, local: id === 'local-model' }),
      complete: async (id: string, instruction: string, input: string, effort?: string) => {
        modelCalls.push(id)

        modelInstructions.push(instruction)

        modelEfforts.push(effort)

        return JSON.stringify({
          terms: JSON.parse(input).title.includes('底层逻辑')
            ? ['盈利模式', '价值交换', '商业模式']
            : [],
        })
      },
    }
    const originals = new PersonalKnowledge(models, libraryDirectory)

    originals.handle('knowledge.createNote', {
      title: '52. 商业成立的底层逻辑',
      category: 'knowledge',
      markdown:
        '商业是价值交换。交易能成立，需要解决客户的实际需求，客户愿意支付，交易双方还能持续履约。',
    })

    originals.handle('knowledge.createNote', {
      title: '视频编辑网页源码分析',
      category: 'knowledge',
      markdown: '在浏览器验证视频是否能够播放，遇到解码失败时重新选择格式。',
    })

    originals.close()
    const library = new PersonalKnowledge(
      models,
      libraryDirectory,
      undefined,
      undefined,
      undefined,
      embedding,
      (id) => (id === 'agent-life' ? '优先使用业务词汇。' : undefined),
    )

    t.after(() => library.close())

    library.start()

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    const activities: KnowledgeRetrievalActivity[] = []
    const report = (activity: KnowledgeRetrievalActivity) => {
      activities.push(activity)
    }
    const question = '分析 知衡 是否能盈利'

    assert.deepEqual(modelCalls, [])

    assert.throws(
      () =>
        library.handle('knowledge.configureIndexTerms', {
          modelId: 'missing-model',
        }),
      new RegExp('请选择可用的提词模型', 'u'),
    )

    assert.deepEqual(modelCalls, [])

    library.handle('knowledge.configureIndexTerms', { modelId: 'remote-model' })

    assert.throws(
      () => library.handle('knowledge.configureIndexTerms', { effort: 'unsupported' }),
      new RegExp('不支持所选思考强度', 'u'),
    )

    library.handle('knowledge.configureIndexTerms', { effort: 'low' })

    library.handle('knowledge.configureIndexTerms', { agentId: 'agent-life' })

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.deepEqual(modelCalls, [])

    library.handle('knowledge.backfillIndexTerms', {})

    assert.deepEqual(library.handle('knowledge.indexTermsBackfillStatus', {}), {
      status: 'running',
      checked: 0,
      processed: 0,
    })

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.deepEqual(library.handle('knowledge.indexTermsBackfillStatus', {}), {
      status: 'completed',
      checked: 2,
      processed: 1,
      total: 2,
    })

    assert.deepEqual(modelCalls, ['remote-model', 'remote-model'])

    assert.deepEqual(modelEfforts, ['low', 'low'])

    assert.ok(modelInstructions.every((text) => text.includes('优先使用业务词汇。')))
    const framework = await library.conversationContext(question, 'all', report)

    assert.match(framework ?? '', new RegExp('商业是价值交换', 'u'))

    assert.doesNotMatch(framework ?? '', new RegExp('盈利模式', 'u'))

    assert.equal(modelCalls.length, 2)

    assert.deepEqual(
      activities.at(-1)?.citations?.map(({ title }) => title),
      ['52. 商业成立的底层逻辑'],
    )

    assert.ok(activities.every(({ stage }) => stage !== 'empty'))

    library.handle('knowledge.backfillIndexTerms', {})

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.equal(modelCalls.length, 2)

    library.handle('knowledge.configureIndexTerms', { modelId: 'local-model' })

    library.handle('knowledge.import', {
      title: '知衡商业模型',
      type: 'document',
      date: '2026-12-01',
      text: '知衡按席位收取订阅费。对比收入、推理成本和售后支出，才能评估能否盈利。',
      daily: false,
    })

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }
    const direct = await library.conversationContext(question, 'all', report)

    assert.match(direct ?? '', new RegExp('知衡商业模型', 'u'))

    assert.equal(modelCalls.length, 2)

    assert.equal(activities.at(-1)?.citations?.[0]?.title, '知衡商业模型')

    library.handle('knowledge.backfillIndexTerms', {})

    while (library.busy) {
      await delay(10, undefined, { signal: t.signal })
    }

    assert.equal(modelCalls.length, 3)

    assert.equal(modelCalls.at(-1), 'local-model')

    assert.equal(modelEfforts.at(-1), undefined)

    library.handle('knowledge.configureIndexTerms', { modelId: '' })

    assert.throws(
      () => library.handle('knowledge.backfillIndexTerms', {}),
      new RegExp('请先选择可用的提词模型', 'u'),
    )
  },
)
