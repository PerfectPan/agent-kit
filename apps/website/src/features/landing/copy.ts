import type { Lang } from "../../lib/language.ts";
export type { Lang } from "../../lib/language.ts";

/** @internal */
export interface Localized {
  readonly en: string;
  readonly zh: string;
}

/** Every visible landing string.
 * @internal
 */
export const copy = {
  navDocs: { en: "Docs", zh: "文档" },
  navApi: { en: "API", zh: "API" },
  navGithub: { en: "GitHub", zh: "GitHub" },
  primaryNav: { en: "Primary", zh: "主导航" },
  heroTitle: { en: "The Universal Agent Toolkit", zh: "通用 Agent 工具库" },
  heroLead: {
    en: "Detect installs, read sessions and token usage, hook into lifecycles, drive over ACP, and coordinate parallel runs — switching agents only changes one id.",
    zh: "检测本机安装状态、读取会话与 Token 用量、接入 Hook 与 ACP，以及多 Agent 并发协作——切换不同 Agent，代码只需改一个 id。"
  },
  getStarted: { en: "Get started", zh: "快速开始" },
  copy: { en: "Copy", zh: "复制" },
  copied: { en: "Copied", zh: "已复制" },
  copyInstall: { en: "Copy the install command", zh: "复制安装命令" },
  outputFields: { en: "fields", zh: "字段" },
  outputRaw: { en: "raw", zh: "原始" },
  factsStrip: { en: "Kit facts", zh: "工具库概况" },
  factsEntries: { en: "subpath entries", zh: "个独立入口" },
  factsPackages: { en: "packages", zh: "个包" },
  factsZeroDep: { en: "zero-dep entries", zh: "个零依赖入口" },
  factsTypescript: { en: "TypeScript", zh: "TypeScript" },
  stepExecute: { en: "Execute", zh: "执行" },
  stepReview: { en: "Review", zh: "评审" },
  stepRework: { en: "Rework", zh: "返工" },
  stepPr: { en: "PR", zh: "PR" },
  outputLabel: { en: "output", zh: "输出" },
  sampleLabel: { en: "sample", zh: "示例" },
  agentLabel: { en: "Agent", zh: "Agent" },
  notSupportedYet: { en: "not supported yet", zh: "暂不支持" },
  tasksLabel: { en: "Tasks", zh: "任务" },
  taskDetect: { en: "Detect", zh: "检测" },
  taskHooks: { en: "Hook events", zh: "Hook 事件" },
  taskSessions: { en: "Sessions", zh: "会话" },
  taskUsage: { en: "Token usage", zh: "Token 用量" },
  taskDrive: { en: "Drive (ACP)", zh: "驱动（ACP）" },
  taskCoordinate: { en: "Coordinate", zh: "多 Agent 协作" },
  layerTitle: { en: "Unified adapter layer", zh: "统一适配层" },
  layerBody: {
    en: "Build your status bar, usage dashboard, or orchestrator once against agent-kit. When a new Agent arrives, plug in a provider instead of rewriting your tool.",
    zh: "状态栏、用量看板或任务编排器只需写一次。每当出现新的 Agent，只需接入一个 Provider，不必重写业务代码。"
  },
  yourTools: { en: "Your tools", zh: "你的工具" },
  toolUsage: { en: "Usage dashboard", zh: "用量看板" },
  toolStatus: { en: "Status bar", zh: "状态栏" },
  toolHook: { en: "Hook script", zh: "Hook 脚本" },
  toolEditor: { en: "Editor plugin", zh: "编辑器插件" },
  toolOrchestrator: { en: "Orchestrator", zh: "编排器" },
  toolRunner: { en: "Task runner", zh: "任务执行器" },
  toolViewer: { en: "Session viewer", zh: "会话查看器" },
  toolkit: { en: "Toolkit", zh: "工具库" },
  connection: { en: "Connection", zh: "连接" },
  coordination: { en: "Coordination", zh: "协作" },
  providersLabel: { en: "Providers", zh: "Providers" },
  yourAgent: { en: "+ your Agent", zh: "+ 你的 Agent" },
  connectTitle: { en: "Entries & size budgets", zh: "模块与体积" },
  connectBody: {
    en: "Import only what you need. Each subpath bundles independently, passes CI size budgets, and runs in Node, browsers, or lightweight hook processes.",
    zh: "连接单个 Agent 用 agent-kit，多 Agent 并发协作用 agent-kit-collab。每个子路径独立打包、CI 校验体积上限，兼容 Node、浏览器与 Hook 进程。"
  },
  blurbDiscovery: {
    en: "Detect installed, runnable, and signed-in Agents",
    zh: "检测本机已安装、可运行与已登录的 Agent"
  },
  blurbSessions: {
    en: "List sessions fast by reading only file heads and tails",
    zh: "只读文件首尾，快速列出会话列表"
  },
  blurbTranscript: { en: "Reconstruct ordered events, including subagents", zh: "按时序还原完整对话与子 Agent 事件" },
  blurbUsage: { en: "Scan token usage incrementally across runs", zh: "增量扫描 Token 用量，只处理新增记录" },
  blurbCost: { en: "Estimate spend from your own price table", zh: "按自定义价格表估算每次调用费用" },
  blurbCostPrices: { en: "Bundled LiteLLM model price snapshot", zh: "内置 LiteLLM 模型价格快照" },
  blurbEvents: { en: "Normalize hook payloads into lifecycle phases", zh: "将各家 Hook 载荷归一化为生命周期事件" },
  blurbHarness: {
    en: "Install and uninstall hooks and skills with a ledger",
    zh: "带操作账本的 Hook 与 Skill 安装卸载"
  },
  blurbAcp: { en: "Drive agent sessions programmatically over ACP", zh: "通过 ACP 协议以代码方式驱动 Agent" },
  blurbRedact: { en: "Mask home paths and secrets before logging", zh: "日志输出前自动脱敏主目录与密钥" },
  blurbLock: { en: "Keep a single daemon instance running per machine", zh: "单机进程锁，防止守护进程重复启动" },
  blurbLease: { en: "Single-owner task leases with fencing tokens", zh: "带 Fencing Token 的任务租约，确保单写者" },
  blurbLanes: {
    en: "Serialize turns per key under a global concurrency cap",
    zh: "按 Key 串行排队，受全局并发上限保护"
  },
  collabNote: {
    en: "For orchestrators and daemons coordinating multiple agents side by side.",
    zh: "面向同时调度多个 Agent 的编排器与后台守护进程。"
  },
  legendBefore: {
    en: "Compressed size budget (gzip + brotli), enforced in CI",
    zh: "压缩体积上限，每次提交均由 CI 强制校验"
  },
  sizeBudget: { en: "compressed size budget", zh: "压缩体积上限" },
  noDeps: { en: "zero deps", zh: "零依赖" },
  builtTitle: { en: "Built with agent-kit", zh: "应用案例" },
  builtBody: { en: "Open-source tools already powered by agent-kit.", zh: "已经基于 agent-kit 构建并开源的工具。" },
  presenceBody: {
    en: "Syncs locally active Agents and today's token spend into a live Feishu signature preview.",
    zh: "把本机正在运行的 Agent 与当日 Token 消耗，实时同步到飞书个人签名预览。"
  },
  loopBody: {
    en: "Drives Agents end-to-end through execution, code review, rework, and PR handoff.",
    zh: "自动驱动 Agent 完成任务执行、代码评审、返工修复到 PR 交付的完整闭环。"
  },
  viewOnGithub: { en: "View on GitHub →", zh: "查看 GitHub 仓库 →" },
  presenceGithub: { en: "View on GitHub →", zh: "查看 GitHub 仓库 →" },
  loopGithub: { en: "View on GitHub →", zh: "查看 GitHub 仓库 →" },
  addProject: {
    en: "Built something with agent-kit? Submit your project →",
    zh: "基于 agent-kit 做了工具？提交到这里展示 →"
  },
  sampleData: { en: "Sample preview", zh: "界面示例" },
  presenceName: { en: "Lin Yue", zh: "林越" },
  presenceSig: { en: "presence.local/status", zh: "presence.local/status" },
  presenceWorking: { en: "Claude Code · working", zh: "Claude Code · 工作中" },
  presenceIdle: { en: "Codex · idle", zh: "Codex · 空闲" },
  presenceTokens: { en: "Today 48.2M tokens", zh: "今日 48.2M tokens" },
  loopTaskTitle: { en: "Fix the failing date test", zh: "修复失败的日期测试" },
  loopAgentName: { en: "Claude Code", zh: "Claude Code" },
  loopCheckTests: { en: "Tests pass", zh: "测试通过" },
  loopCheckDiff: { en: "Diff reviewed", zh: "已看 diff" },
  loopCheckNotes: { en: "Description filled", zh: "描述已写" },
  loopPrChip: { en: "PR #128", zh: "PR #128" },
  loopPr: { en: "#128 ready for review", zh: "#128 待评审" },
  groupRead: { en: "Read & inspect", zh: "读取与观测" },
  groupHook: { en: "Hook & drive", zh: "接入与驱动" },
  groupUtilities: { en: "Utilities", zh: "通用工具" },
  groupCollab: { en: "Multi-agent coordination", zh: "多 Agent 协作原语" },
  providersTitle: { en: "Built-in Agents", zh: "内置 Agent" },
  providersBody: {
    en: "17 Agents ready out of the box, verified by a shared conformance suite. Any other Agent plugs in as a provider.",
    zh: "开箱支持 17 个主流 Agent，由同一套一致性测试保障行为统一；任何其他 Agent 都可以作为自定义 Provider 接入。"
  },
  colDetect: { en: "Detect", zh: "检测" },
  colHooks: { en: "Hooks", zh: "Hooks" },
  colInstall: { en: "Install", zh: "安装" },
  colSessions: { en: "Sessions", zh: "会话" },
  colUsage: { en: "Usage", zh: "用量" },
  colAcp: { en: "ACP", zh: "ACP" },
  addProvider: { en: "Add your own Agent", zh: "接入你的 Agent" },
  addProviderBody: {
    en: "Plug in a provider and validate it with the same conformance suite.",
    zh: "实现一个 Provider，用同一套一致性测试验证。"
  },
  filterAll: { en: "All", zh: "全部" },
  filterByCapability: { en: "Filter providers by capability", zh: "按能力筛选 Provider" },
  supported: { en: "Supported", zh: "支持" },
  partial: { en: "Partial", zh: "部分支持" },
  unsupported: { en: "Not supported", zh: "不支持" },
  noteCline: {
    en: "CLI hooks and ACP · local sessions and usage not yet supported",
    zh: "支持 CLI Hook 与 ACP · 暂不支持本地会话与用量"
  },
  noteAmp: {
    en: "No local sessions, usage, or native ACP",
    zh: "暂不支持本地会话、用量与原生 ACP"
  },
  noteDroid: {
    en: "Persisted sessions and usage formats unverified",
    zh: "持久化会话与用量格式尚未核实"
  },
  noteKilo: {
    en: "No local session reader or usage decoder yet",
    zh: "暂不支持本地会话读取与用量解码"
  },
  noteCursor: {
    en: "Desktop app, now Grok Build; CLI legacy · no session reader or usage decoder yet",
    zh: "桌面应用，现为 Grok Build；CLI 已为旧版 · 暂不支持会话读取与用量解码"
  },
  noteDsh: {
    en: "No hook dialect · skills-only install",
    zh: "暂不支持 Hook · 安装仅支持 skills"
  },
  dshInstallNote: {
    en: "Skills only (no command-hook strategy)",
    zh: "仅支持 skills（无命令式 Hook 策略）"
  },
  guidesTitle: { en: "Get started", zh: "开始使用" },
  guidesBody: {
    en: "Install the toolkit, import only the entries you need, and connect to any Agent through one typed API.",
    zh: "安装依赖、按需引入子路径入口，用同一套 TypeScript 接口连接任意 Agent。"
  },
  readGuide: { en: "Guides", zh: "指南" },
  apiReference: { en: "API reference", zh: "API 参考" },
  footerBreak: { en: "0.x: minor releases may break", zh: "0.x：次版本可能包含破坏性变更" },
  navNpm: { en: "npm", zh: "npm" },
  navChangelog: { en: "Changelog", zh: "更新日志" }
} as const satisfies Record<string, Localized>;

export type CopyKey = keyof typeof copy;

export function text(lang: Lang, key: CopyKey): string {
  return copy[key][lang];
}
