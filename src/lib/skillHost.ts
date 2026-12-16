/**
 * 技能宿主薄封装（Web 客户端）
 * ------------------------------------------------------------------
 * 技能的定义、扫描、解压、签名校验、授权与安装全部在 Lumia Agent 主进程；
 * 本文件只把 Agent 暴露的 P5 窄桥（`desktop:skills:*`）转成前端可用的
 * 查询/安装/进度/调用接口，不包含任何技能核心逻辑，也不自造通信协议。
 *
 * 浏览器独立部署时没有 `window.lumiaDesktop`，此时显式报「不可用」，
 * 由界面降级提示，而不是在前端本地伪造一套技能实现。
 */

export type SkillRisk = "low" | "medium" | "high" | "unverified"

/** 与 Lumia Agent P5 `SkillStatusEntry` 对齐的只读视图字段。 */
export interface AgentSkill {
  id: string
  coordinate: string
  name: string
  description: string
  version: string
  scope: string
  enabled: boolean
  scanState: string
  risk: SkillRisk
  capabilitiesDeclared: boolean
  approvalRequired: boolean
  missingGrants: string[]
  installed: boolean
  installedVersion: string | null
  brokenReason?: string
}

export interface AgentSkillSearchItem {
  provider: string
  backend: string
  coordinate: string
  slug: string
  name: string
  description: string
  version: string
}

export interface AgentSkillSearchResult {
  query: string
  provider: string
  results: AgentSkillSearchItem[]
  fallback: { from: string; to: string; reason: string } | null
}

export interface AgentSkillInstallResult {
  status: string
  coordinate: string
  toVersion: string
  security: {
    allowed: boolean
    kind: string
    reason: string
    risk: SkillRisk
    missing: string[]
    requiresHighRiskAck: boolean
  } | null
}

export interface AgentSkillInvokeResult {
  coordinate: string
  deniedReason?: string
  body?: string
  bodyTruncated?: boolean
}

export interface AgentSkillProgress {
  installId: string
  coordinate: string
  phase: string
  percent: number
  message: string
}

interface SkillHostBridge {
  skills: {
    status(): Promise<{ total: number; broken: number; entries: AgentSkill[] }>
    list(): Promise<{ skills: AgentSkill[] }>
    search(request: { query: string; limit?: number }): Promise<AgentSkillSearchResult>
    install(request: { coordinate: string; version?: string }): Promise<AgentSkillInstallResult>
    update(coordinate: string): Promise<AgentSkillInstallResult>
    uninstall(coordinate: string): Promise<{ status: string; coordinate: string }>
    invoke(request: { coordinate: string }): Promise<AgentSkillInvokeResult>
  }
  onEvent?(listener: (event: { type?: string } & AgentSkillProgress) => void): () => void
}

declare global {
  interface Window {
    lumiaDesktop?: SkillHostBridge
  }
}

export class SkillHostUnavailableError extends Error {
  constructor() {
    super("技能宿主不可用：请在 Lumia Agent 桌面客户端中打开技能管理")
    this.name = "SkillHostUnavailableError"
  }
}

export function getSkillHost(): SkillHostBridge | null {
  if (typeof window === "undefined") return null
  return window.lumiaDesktop ?? null
}

export function isSkillHostAvailable(): boolean {
  return getSkillHost() !== null
}

function requireHost(): SkillHostBridge {
  const host = getSkillHost()
  if (!host) throw new SkillHostUnavailableError()
  return host
}

export async function listSkills(): Promise<AgentSkill[]> {
  return (await requireHost().skills.list()).skills
}

export async function getSkillStatus(): Promise<{
  total: number
  broken: number
  entries: AgentSkill[]
}> {
  return requireHost().skills.status()
}

export async function searchSkills(
  query: string,
  limit = 10,
): Promise<AgentSkillSearchResult> {
  return requireHost().skills.search({ query, limit })
}

export async function installSkill(
  coordinate: string,
  version?: string,
): Promise<AgentSkillInstallResult> {
  return requireHost().skills.install({ coordinate, version })
}

export async function updateSkill(coordinate: string): Promise<AgentSkillInstallResult> {
  return requireHost().skills.update(coordinate)
}

export async function uninstallSkill(coordinate: string): Promise<{ status: string }> {
  return requireHost().skills.uninstall(coordinate)
}

export async function invokeSkill(coordinate: string): Promise<AgentSkillInvokeResult> {
  return requireHost().skills.invoke({ coordinate })
}

/** 订阅安装进度事件；不可用或无事件桥时返回空取消函数。 */
export function onSkillInstallProgress(
  listener: (progress: AgentSkillProgress) => void,
): () => void {
  const host = getSkillHost()
  if (!host?.onEvent) return () => undefined
  return host.onEvent((event) => {
    if (event.type === "skills:install-progress") listener(event)
  })
}
