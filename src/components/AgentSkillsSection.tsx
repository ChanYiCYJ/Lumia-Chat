/**
 * Agent 技能视图（Web 薄客户端）
 * ------------------------------------------------------------------
 * 技能的定义、扫描、解压、签名校验、授权与安装全部在 Lumia Agent 主进程；
 * 这里只通过 lib/skillHost.ts 请求状态/列表/搜索/安装/更新/卸载/调用，
 * 并展示结果，不在前端执行任何技能核心逻辑。
 */
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  getSkillStatus,
  installSkill,
  invokeSkill,
  isSkillHostAvailable,
  onSkillInstallProgress,
  searchSkills,
  uninstallSkill,
  updateSkill,
} from "../lib/skillHost";
import type {
  AgentSkill,
  AgentSkillProgress,
  AgentSkillSearchResult,
  SkillRisk,
} from "../lib/skillHost";

const SKILL_RISK_LABEL: Record<SkillRisk, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
  unverified: "未验证",
};

const SKILL_RISK_TONE: Record<SkillRisk, string> = {
 low: "bg-[var(--tone-success-soft)] text-success-strong dark:bg-[var(--tone-success-soft)] dark:text-success-strong",
 medium: "bg-[var(--tone-warning-soft)] text-warning-strong dark:bg-[var(--tone-warning-soft)] dark:text-warning-strong",
 high: "bg-[var(--tone-danger-soft)] text-danger-strong dark:bg-[var(--tone-danger-soft)] dark:text-danger-strong",
  unverified: "bg-sunken text-fg-muted",
};

const SKILL_PHASE_LABEL: Record<string, string> = {
  resolving: "解析来源",
  downloading: "下载包",
  scanning: "安全扫描",
  verifying: "签名校验",
  authorizing: "等待授权",
  installing: "写入技能目录",
  indexing: "刷新索引",
  done: "完成",
};

function skillErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function skillSource(skill: AgentSkill): string {
  const handle = /^@([^/]+)\//.exec(skill.coordinate)?.[1];
  return handle || skill.scope || "未知来源";
}

function skillState(skill: AgentSkill): string {
  if (skill.scanState === "broken") return "损坏";
  if (!skill.installed) return "未安装";
  if (skill.approvalRequired) return "待授权";
  if (!skill.enabled) return "已停用";
  return "已启用";
}

interface SkillAction {
  kind: "install" | "update" | "uninstall";
  coordinate: string;
  name: string;
  version?: string;
}

/**
 * Agent 技能视图：只发请求、只展示结果。
 * 安装、扫描、校验、授权与卸载全部由 Lumia Agent 主进程执行。
 */
export function AgentSkillsSection({ compact = false }: { compact?: boolean }) {
  const available = isSkillHostAvailable();
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [broken, setBroken] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState<AgentSkillSearchResult | null>(null);
  const [progress, setProgress] = useState<AgentSkillProgress | null>(null);
  const [invokeOutput, setInvokeOutput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<SkillAction | null>(null);

  const refresh = useCallback(async () => {
    if (!available) return;
    try {
      const status = await getSkillStatus();
      setSkills(status.entries);
      setBroken(status.broken);
      setError("");
    } catch (caught) {
      setError(skillErrorText(caught));
    } finally {
      setLoaded(true);
    }
  }, [available]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(
    () =>
      onSkillInstallProgress((event) => {
        setProgress(event);
        if (event.phase === "done") void refresh();
      }),
    [refresh],
  );

  const runSearch = async () => {
    const text = query.trim();
    if (!text || !available) return;
    setSearching(true);
    try {
      setSearch(await searchSkills(text, 10));
      setError("");
    } catch (caught) {
      setError(skillErrorText(caught));
    } finally {
      setSearching(false);
    }
  };

  const confirmAction = async () => {
    const action = pending;
    setPending(null);
    if (!action) return;
    setBusy(action.kind);
    try {
      if (action.kind === "install") {
        const result = await installSkill(action.coordinate, action.version);
        setError(
          result.status === "blocked"
            ? `安装被阻止：${result.security?.reason ?? "安全门禁未通过"}`
            : "",
        );
      } else if (action.kind === "update") {
        await updateSkill(action.coordinate);
      } else {
        await uninstallSkill(action.coordinate);
      }
      await refresh();
    } catch (caught) {
      setError(`${action.kind} 失败：${skillErrorText(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  const invoke = async (skill: AgentSkill) => {
    setBusy(`invoke:${skill.coordinate}`);
    try {
      const result = await invokeSkill(skill.coordinate);
      setInvokeOutput(
        result.deniedReason ?? result.body ?? "调用完成（没有返回正文）",
      );
      setError("");
    } catch (caught) {
      setError(`调用失败：${skillErrorText(caught)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-xs font-semibold text-fg-muted">
            Agent 技能 · SkillHub
          </h4>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-faint">
            由 Lumia Agent 管理：扫描、签名校验、授权与安装都在桌面端执行。
          </p>
        </div>
        {available && (
          <button
            className="shrink-0 cursor-pointer rounded-control border border-line bg-surface px-2.5 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
            onClick={() => void refresh()}
          >
            刷新
          </button>
        )}
      </div>

      {!available ? (
        <div className="mt-2 rounded-control border border-dashed border-line px-3 py-3">
          <p className="text-xs leading-relaxed text-fg-muted">
            当前浏览器没有连接 Lumia Agent。请在桌面客户端中打开本页管理技能；
            Web 端不执行扫描、解压、签名校验或 CLI。
          </p>
        </div>
      ) : (
        <>
          {error && (
            <p className="mt-2 rounded-control border border-danger/30 bg-danger/5 px-3 py-2 text-xs leading-relaxed text-danger">
              {error}
            </p>
          )}

          <div className="mt-2 flex items-center justify-between text-xs text-fg-faint">
            <span>
              共 {skills.length} 个{broken > 0 ? ` · 异常 ${broken}` : ""}
            </span>
            {progress && (
              <span className="tabular-nums">
                {progress.coordinate} · {SKILL_PHASE_LABEL[progress.phase] ?? progress.phase}{" "}
                {progress.percent}%
              </span>
            )}
          </div>

          {progress && (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-line/60">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
              />
            </div>
          )}

          <div className="mt-1.5 divide-y divide-line/60">
            {skills.map((skill) => (
              <div
                key={skill.id}
                className={`flex items-center gap-2.5 ${compact ? "py-1.5" : "py-2"}`}
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-control bg-sunken text-sub font-semibold text-fg-muted">
                  {skill.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-meta font-medium text-fg">
                      {skill.name}
                    </span>
                    <span className="shrink-0 text-xs text-fg-faint">
                      {skill.coordinate}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-fg-muted">
                    {skill.description || "（无描述）"} · 来源 {skillSource(skill)} ·
                    版本 {skill.installedVersion ?? skill.version}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-fg-faint">
                  {skillState(skill)}
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${SKILL_RISK_TONE[skill.risk] ?? SKILL_RISK_TONE.unverified}`}
                >
                  {SKILL_RISK_LABEL[skill.risk] ?? "未验证"}
                </span>
                <button
                  className="shrink-0 cursor-pointer rounded-[8px] px-2 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
                  disabled={busy !== null}
                  onClick={() => void invoke(skill)}
                >
                  调用
                </button>
                <button
                  className="shrink-0 cursor-pointer rounded-[8px] px-2 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={busy !== null || !skill.installed}
                  onClick={() =>
                    setPending({
                      kind: "update",
                      coordinate: skill.coordinate,
                      name: skill.name,
                      version: skill.installedVersion ?? skill.version,
                    })
                  }
                >
                  更新
                </button>
                <button
                  className="shrink-0 cursor-pointer rounded-[8px] px-2 py-1 text-xs text-danger transition hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={busy !== null || !skill.installed}
                  onClick={() =>
                    setPending({
                      kind: "uninstall",
                      coordinate: skill.coordinate,
                      name: skill.name,
                    })
                  }
                >
                  卸载
                </button>
              </div>
            ))}
            {loaded && skills.length === 0 && (
              <p className="py-3 text-center text-xs text-fg-muted">
                还没有技能，可在下方搜索安装。
              </p>
            )}
          </div>

          <div className="mt-3 flex gap-2">
            <input
              className="min-w-0 flex-1 rounded-control border border-line bg-surface px-2.5 py-1.5 text-xs text-fg outline-none focus:border-accent"
              placeholder="搜索 SkillHub，例如 calendar"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void runSearch();
              }}
            />
            <button
              className="shrink-0 cursor-pointer rounded-control border border-line bg-surface px-2.5 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
              disabled={searching}
              onClick={() => void runSearch()}
            >
              {searching ? "搜索中…" : "搜索"}
            </button>
          </div>

          {search && (
            <div className="mt-1.5 divide-y divide-line/60">
              {search.results.map((item) => (
                <div key={item.coordinate} className="flex items-center gap-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-meta font-medium text-fg">
                        {item.name}
                      </span>
                      <span className="shrink-0 text-xs text-fg-faint">
                        {item.coordinate}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-fg-muted">
                      {item.description || "（无描述）"} · {item.provider}/
                      {item.backend} · 版本 {item.version}
                    </p>
                  </div>
                  <button
                    className="shrink-0 cursor-pointer rounded-[8px] border border-line px-2 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
                    disabled={busy !== null}
                    onClick={() =>
                      setPending({
                        kind: "install",
                        coordinate: item.coordinate,
                        name: item.name,
                        version: item.version,
                      })
                    }
                  >
                    安装
                  </button>
                </div>
              ))}
              {search.results.length === 0 && (
                <p className="py-3 text-center text-xs text-fg-muted">
                  没有找到匹配技能。
                </p>
              )}
            </div>
          )}

          {invokeOutput && (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-control border border-line bg-sunken px-3 py-2 font-sans text-xs leading-relaxed text-fg-muted">
              {invokeOutput}
            </pre>
          )}
        </>
      )}

      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.kind === "install"
            ? `安装技能「${pending.name}」？`
            : pending?.kind === "update"
              ? `更新技能「${pending.name}」？`
              : `卸载技能「${pending?.name ?? ""}」？`
        }
        message={
          pending?.kind === "uninstall"
            ? "将删除技能目录、安装状态与授权记录，操作会写入 Agent 审计。"
            : "请求会交给 Lumia Agent 执行下载、扫描、校验与授权核对。"
        }
        danger={pending?.kind === "uninstall"}
        confirmText={
          pending?.kind === "install"
            ? "安装"
            : pending?.kind === "update"
              ? "更新"
              : "卸载"
        }
        onCancel={() => setPending(null)}
        onConfirm={() => void confirmAction()}
      />
    </div>
  );
}
