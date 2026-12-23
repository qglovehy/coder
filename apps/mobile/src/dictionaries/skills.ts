export const skillLabels: Record<string, [string, string]> = {
  'review-agent': ['代码审查', '检查代码中的问题并提供修改建议'],
  'artifact-template-analytics-dashboard': [
    '分析仪表盘',
    '根据电脑上的模板生成分析仪表盘',
  ],
  'artifact-template-business-review': [
    '业务复盘',
    '根据电脑上的模板生成业务复盘',
  ],
  'artifact-template-design-report': [
    '设计报告',
    '根据电脑上的模板生成设计报告',
  ],
  'artifact-template-experiment-analysis': [
    '实验分析',
    '根据电脑上的模板生成实验分析',
  ],
  'artifact-template-financial-budget': [
    '财务预算',
    '根据电脑上的模板生成财务预算',
  ],
  'artifact-template-investment-committee-memo': [
    '投资委员会备忘录',
    '根据电脑上的模板生成投资委员会备忘录',
  ],
  'artifact-template-legal-memorandum': [
    '法律备忘录',
    '根据电脑上的模板生成法律备忘录',
  ],
  'artifact-template-market-trends-report': [
    '市场趋势报告',
    '根据电脑上的模板生成市场趋势报告',
  ],
  'artifact-template-minimal-letterhead': [
    '简约信笺',
    '根据电脑上的模板生成简约信笺',
  ],
  'artifact-template-operating-calendar': [
    '运营日历',
    '根据电脑上的模板生成运营日历',
  ],
  'artifact-template-operating-review': [
    '运营复盘',
    '根据电脑上的模板生成运营复盘',
  ],
  'artifact-template-project-kickoff': [
    '项目启动方案',
    '根据电脑上的模板生成项目启动方案',
  ],
  'artifact-template-project-tracker': [
    '项目进度跟踪',
    '根据电脑上的模板生成项目进度跟踪',
  ],
  'artifact-template-sales-pipeline': [
    '销售管线',
    '根据电脑上的模板生成销售管线',
  ],
  'artifact-template-simple-dark-mode': [
    '暗色模板',
    '根据电脑上的模板生成暗色模板',
  ],
  'artifact-template-simple-light-mode': [
    '浅色模板',
    '根据电脑上的模板生成浅色模板',
  ],
  'artifact-template-strategy-memorandum': [
    '战略备忘录',
    '根据电脑上的模板生成战略备忘录',
  ],
  'artifact-template-system-design': [
    '系统设计',
    '根据电脑上的模板生成系统设计',
  ],
  'artifact-template-team-alignment': [
    '团队目标对齐',
    '根据电脑上的模板生成团队目标对齐',
  ],
  'artifact-template-three-statement-forecast': [
    '三表财务预测',
    '根据电脑上的模板生成三表财务预测',
  ],

  'openai-docs': ['OpenAI 文档', '查询 Codex、模型及 OpenAI 接口的官方文档'],
  imagegen: ['图片生成', '生成或编辑图片'],
  'skill-creator': ['创建技能', '创建或更新可复用的 Codex 技能'],
  'skill-installer': ['安装技能', '安装官方或 GitHub 仓库中的技能'],
  'frontend-code-zip': ['前端源码打包', '按目录结构导出前端源码 ZIP'],
  'backend-code-zip': ['后端源码打包', '导出后端源码，排除依赖和敏感配置'],
  'desktop-project-code-zip': [
    '项目打包到桌面',
    '打包项目源码和配置并验证 ZIP',
  ],
  'source-code-zip': ['全量源码打包', '导出源码和工程配置，排除构建产物'],
  'fix-jsdoc-param-descriptions': [
    '补全参数注释',
    '补全函数入参说明并验证代码规范',
  ],
  'computer-use': ['电脑操作', '通过界面操作应用和浏览器'],
  documents: ['Word 文档', '创建、修改和检查文档版式'],
  pdf: ['PDF 文档', '读取、创建和验证 PDF'],
  presentations: ['演示文稿', '创建或修改 PowerPoint 和幻灯片'],
  spreadsheets: ['电子表格', '处理表格、公式和图表'],
  'excel-live-control': ['操作 Excel', '操作已连接的 Excel 工作簿'],
  'template-creator': ['创建模板', '将参考内容制作成可复用模板'],
  visualize: ['交互可视化', '展示流程、数据及交互演示'],
  'plugin-management': ['插件管理', '查询和管理插件连接及权限'],
  'figma-code-connect': ['Figma 组件映射', '维护设计组件与代码之间的映射'],
  'figma-create-new-file': ['新建 Figma 文件', '创建设计、白板或幻灯片文件'],
  'figma-design-to-code': ['Figma 设计转代码', '将设计实现为应用代码'],
  'figma-generate-design': ['生成 Figma 页面', '将应用界面组装为 Figma 设计'],
  'figma-generate-diagram': ['Figma 流程图', '创建架构、流程及时序图'],
  'figma-generate-library': ['Figma 设计系统', '创建组件库、变量和主题'],
  'figma-generative-plugins': ['Figma 生成式插件', '创建或更新可复用设计插件'],
  'figma-implement-motion': ['实现设计动效', '将 Figma 动画实现到应用代码'],
  'figma-shaders': ['Figma 着色器', '创建着色器及程序化视觉效果'],
  'figma-swiftui': ['SwiftUI 与 Figma', '转换 SwiftUI 界面和 Figma 设计'],
  'figma-use': ['操作 Figma', '读取或修改设计节点和布局'],
  'figma-use-figjam': ['操作 FigJam', '创建或修改设计白板'],
  'figma-use-motion': ['Figma 动画', '处理关键帧和设计动画'],
  'figma-use-slides': ['Figma 幻灯片', '创建或修改演示页面'],
  'create-pet': ['创建虚拟宠物', '创建和验证虚拟宠物动画'],
  pets: ['虚拟宠物管理', '查询和管理已有虚拟宠物'],
  'update-pet': ['更新虚拟宠物', '修改虚拟宠物及动画素材'],
}
