import { useMemo, useState } from "react";
import {
  getLocalCfg,
  saveLocalCfg,
  clearLocalCfg,
  type LocalAIConfig,
} from "../lib/localCfg";
import {
  PROVIDER_PRESETS,
  detectProvider,
  type AiProvider,
} from "../lib/providerPresets";
import {
  testModelConnection,
  fetchProviderModels,
  formatLatency,
  type TestConnectionResult,
} from "../lib/providerTest";
import { btnPrimary, btnSoft, inputCls } from "./ui";

export type LocalApiVariant = "inline" | "modal" | "page";

export interface LocalApiFormProps {
  pageId: number;
  /** 保存/清除后回调（modal 在此负责关闭，inline 在此刷新外层状态） */
  onSaved: () => void;
  /** 渲染风格：page/modal=完整配置页；inline=设置页内的紧凑形态 */
  variant?: LocalApiVariant;
  /** inline 模式下显示“自定义 API 已启用（限制已解除）”提示 */
  showEnabledHint?: boolean;
}

/** 密钥脱敏：只露首尾少量字符，保存后展示用 */
function maskApiKey(key: string): string {
  const s = (key || "").trim();
  if (!s) return "";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

/** 把连接测试的失败原因翻译成可执行的下一步 */
function suggestionFor(r: TestConnectionResult): string {
  if (r.ok) return "";
  const m = r.message;
  if (/401|403|认证|密钥/.test(m))
    return "确认密钥完整、未过期，并与所选服务商匹配；部分服务商需要单独开通模型权限。";
  if (/404|不存在/.test(m))
    return "检查 Base URL 是否包含 /v1，以及模型名称是否拼写正确。";
  if (/429|频繁|额度/.test(m))
    return "稍后再试，或到服务商控制台确认余额与速率限制。";
  if (/网络|fetch|Failed/.test(m))
    return "检查网络连接与 Base URL 是否可访问；如在国内访问境外服务，可能需要代理。";
  if (/响应格式/.test(m))
    return "确认接口为 OpenAI 兼容格式（/v1/chat/completions），而不是网页或其他 API。";
  if (/服务端|500/.test(m)) return "服务商暂时异常，稍后重试或换一个模型。";
  return "核对接口地址、密钥与模型名称后重试。";
}

/**
 * 模型接入表单（LocalApiModal / 独立配置页 / 设置页共用）。
 *
 * 交互取向：
 * - 服务商是轻量列表，不做宣传卡片；选中只改变背景与勾选标记
 * - 默认只展示完成接入必需的 API Key 与模型；Base URL / 提示词收进高级设置
 * - 已保存的密钥不回填到输入框，只显示脱敏结果；留空保存则保持原密钥
 * - 连接测试与保存分开：测试失败时给出真实原因和建议，不泄露密钥
 */
export function LocalApiForm({
  pageId,
  onSaved,
  variant = "inline",
  showEnabledHint = false,
}: LocalApiFormProps) {
  const isInline = variant === "inline";
  const [saved, setSaved] = useState<LocalAIConfig>(() => getLocalCfg(pageId));
  const hasSaved = !!(saved.endpoint && saved.apiKey && saved.model);
  const [editing, setEditing] = useState(!isInline || !hasSaved);
  const [cfg, setCfg] = useState<LocalAIConfig>(() => ({
    endpoint: saved.endpoint,
    apiKey: "",
    model: saved.model,
    prompt: saved.prompt || "",
  }));
  const [selected, setSelected] = useState<AiProvider | null>(() => {
    if (!saved.endpoint && !saved.model) return null;
    return detectProvider(saved.endpoint, saved.model);
  });
  const [advanced, setAdvanced] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetched, setFetched] = useState<string[]>([]);
  const [fetchMsg, setFetchMsg] = useState("");
  const [formError, setFormError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const preset = useMemo(
    () => PROVIDER_PRESETS.find((p) => p.id === selected),
    [selected],
  );

  /** 模型候选 = 预设推荐 + 自动拉取（去重） */
  const modelOptions = useMemo(() => {
    const set = new Set<string>();
    preset?.models.forEach((m) => set.add(m));
    fetched.forEach((m) => set.add(m));
    return Array.from(set);
  }, [preset, fetched]);

  /** 实际要提交的配置：输入框留空时沿用已保存值（密钥不回填也能测试/保存） */
  const target = () => ({
    endpoint: cfg.endpoint.trim() || saved.endpoint,
    apiKey: cfg.apiKey.trim() || saved.apiKey,
    model: cfg.model.trim() || saved.model,
    prompt: (cfg.prompt || "").trim(),
  });

  const applyPreset = (id: AiProvider) => {
    setSelected(id);
    setFormError("");
    setTestResult(null);
    if (id === "other") {
      setAdvanced(true);
      return;
    }
    const p = PROVIDER_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setCfg((prev) => ({
      ...prev,
      endpoint: p.endpoint,
      // 当前模型为空、或不属于该服务商时才换成推荐模型，避免覆盖用户已选的同类模型
      model:
        !prev.model.trim() || detectProvider(prev.endpoint, prev.model) !== id
          ? p.model
          : prev.model,
    }));
  };

  const runTest = async () => {
    if (testing) return;
    const t = target();
    setFormError("");
    if (!t.endpoint) {
      setFormError("请先选择服务商或填写接口地址");
      return;
    }
    setTesting(true);
    setTestResult(null);
    const r = await testModelConnection(t);
    setTestResult(r);
    setTesting(false);
  };

  const save = () => {
    const t = target();
    if (!t.endpoint) {
      setFormError("请先选择服务商或填写接口地址");
      return;
    }
    if (!t.apiKey) {
      setFormError("请填写 API Key");
      return;
    }
    if (!t.model) {
      setFormError("请填写或选择模型名称");
      return;
    }
    const next: LocalAIConfig = {
      endpoint: t.endpoint,
      apiKey: t.apiKey,
      model: t.model,
      prompt: t.prompt,
    };
    saveLocalCfg(pageId, next);
    setSaved(next);
    // 保存后不回填真实密钥，只保留脱敏展示
    setCfg((prev) => ({ ...prev, apiKey: "" }));
    setFormError("");
    setEditing(false);
    onSaved();
  };

  const fetchModels = async () => {
    if (fetching) return;
    const t = target();
    if (!t.endpoint || !t.apiKey) {
      setFetchMsg("先在高级设置上方填写接口地址与 API Key");
      return;
    }
    setFetching(true);
    setFetchMsg("");
    const r = await fetchProviderModels({
      endpoint: t.endpoint,
      apiKey: t.apiKey,
    });
    setFetched(r.models);
    setFetchMsg(r.message);
    setFetching(false);
  };

  const remove = () => {
    clearLocalCfg(pageId);
    const empty: LocalAIConfig = {
      endpoint: "",
      apiKey: "",
      model: "",
      prompt: "",
    };
    setSaved(empty);
    setCfg(empty);
    setSelected(null);
    setConfirmDelete(false);
    setTestResult(null);
    setFetchMsg("");
    setFetched([]);
    onSaved();
    if (isInline) setEditing(true);
  };

  /* ---------- 设置页内的已保存状态：只展示脱敏结果 ---------- */
  if (isInline && !editing && hasSaved) {
    const p = detectProvider(saved.endpoint, saved.model);
    const name = PROVIDER_PRESETS.find((x) => x.id === p)?.name || "自定义";
    return (
      <div className="rounded-card border border-line bg-surface px-3 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sub font-medium text-fg">
              {name} · {saved.model}
            </p>
            <p className="mt-0.5 truncate text-sub text-fg-muted">
              {maskApiKey(saved.apiKey)} · 仅保存在本机
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setEditing(true);
                setTestResult(null);
                setFormError("");
              }}
              className="rounded-[var(--tone-radius-sm)] px-2 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
            >
              编辑
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="rounded-[var(--tone-radius-sm)] px-2 py-1 text-xs text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-danger"
            >
              删除
            </button>
          </div>
        </div>
        {confirmDelete && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-[var(--tone-radius-sm)] bg-surface px-2.5 py-2">
            <span className="text-xs text-fg-muted">
              删除本机保存的密钥与配置？
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-[var(--tone-radius-sm)] px-2 py-1 text-xs text-fg-muted transition hover:text-fg"
              >
                取消
              </button>
              <button
                type="button"
                data-variant="ghost"
                data-size="xs"
                onClick={remove}
                className="tone-btn bg-danger/10 px-2 text-danger hover:bg-danger/15"
              >
                删除
              </button>
            </span>
          </div>
        )}
        {showEnabledHint && (
          <p className="mt-1.5 text-sub text-accent">
            自定义 API 已启用（次数/冷却限制已解除）
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={isInline ? "space-y-3" : "space-y-5"}>
      {/* 1. 服务商：轻量列表 / 设置页内收成下拉 */}
      <section>
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <label className="text-meta font-medium text-fg-muted">
            模型服务商
          </label>
          <span className="text-xs text-fg-faint">
            选择后自动填入接口与推荐模型
          </span>
        </div>
        {isInline ? (
          <select
            value={selected ?? ""}
            onChange={(e) =>
              e.target.value &&
              applyPreset(e.target.value as AiProvider)
            }
            className={inputCls}
            aria-label="模型服务商"
          >
            <option value="">选择服务商…</option>
            {PROVIDER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.model}
              </option>
            ))}
            <option value="other">自定义 / 其他</option>
          </select>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            {PROVIDER_PRESETS.map((p) => {
              const active = selected === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-variant="secondary"
                  onClick={() => applyPreset(p.id)}
                  title={p.desc}
                  aria-pressed={active}
                  className={
                    "tone-btn min-h-10 justify-between gap-2 px-3 py-2 text-left text-sub " +
                    (active
                      ? "border-fg bg-[var(--tone-bg-selected)] text-fg"
                      : "bg-surface text-fg-muted hover:border-line-strong hover:bg-[var(--tone-bg-hover)] hover:text-fg")
                  }
                >
                  <span className="truncate text-sub font-medium">
                    {p.name}
                  </span>
                  {active && (
                    <svg
                      className="h-3.5 w-3.5 shrink-0 text-accent"
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M4.5 10.5l3.5 3.5 7.5-7.5" />
                    </svg>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              data-variant="secondary"
              onClick={() => applyPreset("other")}
              aria-pressed={selected === "other"}
              className={
                "tone-btn min-h-10 justify-between gap-2 px-3 py-2 text-left text-sub " +
                (selected === "other"
                  ? "border-fg bg-[var(--tone-bg-selected)] text-fg"
                  : "bg-surface text-fg-muted hover:border-line-strong hover:bg-[var(--tone-bg-hover)] hover:text-fg")
              }
            >
              <span className="truncate text-sub font-medium">
                自定义 / 其他
              </span>
              {selected === "other" && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              )}
            </button>
          </div>
        )}
      </section>

      {/* 2. 必需字段 */}
      <section className="space-y-3">
        <div>
          <label className="mb-1 block text-meta font-medium text-fg-muted">
            API Key
          </label>
          <div className="relative">
            <input
              value={cfg.apiKey}
              onChange={(e) => setCfg({ ...cfg, apiKey: e.target.value })}
              type={showKey ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              placeholder={
                hasSaved
                  ? `已保存 ${maskApiKey(saved.apiKey)}，留空保持不变`
                  : "sk-..."
              }
              className={`${inputCls} pr-10`}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-control p-1.5 text-fg-muted transition hover:bg-sunken hover:text-fg"
              aria-label={showKey ? "隐藏密钥" : "显示密钥"}
              title={showKey ? "隐藏密钥" : "显示密钥"}
            >
              {showKey ? (
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"
                  />
                </svg>
              ) : (
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                </svg>
              )}
            </button>
          </div>
          <p className="mt-1 text-sub leading-4 text-fg-faint">
            密钥仅保存在本机浏览器，发起对话时才会发送给你选择的服务商。
          </p>
        </div>

        <div>
          <label className="mb-1 block text-meta font-medium text-fg-muted">
            模型名称
          </label>
          <input
            value={cfg.model}
            onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
            list="lumia-model-options"
            placeholder="例如 deepseek-v4-flash"
            autoComplete="off"
            spellCheck={false}
            className={inputCls}
          />
          {modelOptions.length > 0 && (
            <>
              <datalist id="lumia-model-options">
                {modelOptions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {modelOptions.slice(0, isInline ? 4 : 8).map((m) => {
                  const chosen = cfg.model === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      data-variant="secondary"
                      data-size="xs"
                      onClick={() => setCfg({ ...cfg, model: m })}
                      title={m}
                      className={
                        "tone-btn max-w-full truncate rounded-full px-2.5 py-1 " +
                        (chosen
                          ? "border-fg bg-[var(--tone-bg-selected)] text-fg"
                          : "bg-surface text-fg-muted hover:border-line-strong hover:text-fg")
                      }
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {/* 3. 自定义接口地址（选中「自定义」时直接可见） */}
      {(selected === "other" || advanced) && (
        <div>
          <label className="mb-1 block text-meta font-medium text-fg-muted">
            Base URL
          </label>
          <input
            value={cfg.endpoint}
            onChange={(e) => setCfg({ ...cfg, endpoint: e.target.value })}
            placeholder="https://api.example.com/v1"
            autoComplete="off"
            spellCheck={false}
            className={inputCls}
          />
        </div>
      )}

      {/* 4. 高级设置（默认折叠） */}
      {!isInline && (
        <div className="border-t border-line pt-1">
          <button
            type="button"
            onClick={() => setAdvanced((v) => !v)}
            aria-expanded={advanced}
            className="flex w-full items-center justify-between py-1.5 text-meta font-medium text-fg-muted transition hover:text-fg"
          >
            <span>高级设置</span>
            <svg
              className={
                "h-3 w-3 transition-transform duration-[var(--dur-base)] " +
                (advanced ? "rotate-180" : "")
              }
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 8.25l-7.5 7.5-7.5-7.5"
              />
            </svg>
          </button>
          {advanced && (
            <div className="space-y-3 pb-1 pt-1 animate-[kfade_0.2s_ease-out]">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-meta font-medium text-fg-muted">
                    可用模型
                  </label>
                  <button
                    type="button"
                    onClick={fetchModels}
                    disabled={fetching}
                    className="text-xs text-fg-muted underline-offset-2 transition hover:text-fg hover:underline disabled:opacity-50"
                  >
                    {fetching ? "正在获取…" : "从接口获取模型列表"}
                  </button>
                </div>
                {fetchMsg && (
                  <p className="text-sub leading-4 text-fg-muted">
                    {fetchMsg}
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-meta font-medium text-fg-muted">
                  自定义提示词（可选）
                </label>
                <textarea
                  value={cfg.prompt}
                  onChange={(e) => setCfg({ ...cfg, prompt: e.target.value })}
                  rows={3}
                  placeholder="覆盖默认人设，仅影响当前机器人、当前浏览器"
                  className={`${inputCls} resize-none leading-relaxed`}
                />
              </div>
              {hasSaved && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="text-xs text-fg-muted transition hover:text-danger"
                >
                  清除本机保存的配置
                </button>
              )}
              {confirmDelete && (
                <div className="flex items-center justify-between gap-2 rounded-control bg-sunken px-2.5 py-2">
                  <span className="text-xs text-fg-muted">
                    确定删除本机保存的密钥与配置？
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-[var(--tone-radius-sm)] px-2 py-1 text-xs text-fg-muted transition hover:text-fg"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-variant="ghost"
                      data-size="xs"
                      onClick={remove}
                      className="tone-btn bg-danger/10 px-2 text-danger hover:bg-danger/15"
                    >
                      删除
                    </button>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 5. 校验 / 测试反馈 */}
      {formError && (
        <p role="alert" className="text-meta leading-5 text-danger">
          {formError}
        </p>
      )}
      {testResult && (
        <div
          role="status"
          className={
            "rounded-control px-3 py-2.5 text-meta leading-5 " +
            (testResult.ok
              ? "bg-accent-soft/70 text-fg"
              : "bg-danger/[0.07] text-fg")
          }
        >
          <p className="flex items-center gap-1.5 font-medium">
            <span
              className={
                testResult.ok ? "text-accent" : "text-danger"
              }
              aria-hidden="true"
            >
              {testResult.ok ? "✓" : "!"}
            </span>
            <span className="min-w-0 flex-1">{testResult.message}</span>
            {testResult.latencyMs != null && (
              <span className="shrink-0 text-xs text-fg-muted">
                {formatLatency(testResult.latencyMs)}
              </span>
            )}
          </p>
          {!testResult.ok && (
            <p className="mt-1 pl-4 text-sub leading-5 text-fg-muted">
              {suggestionFor(testResult)}
            </p>
          )}
        </div>
      )}

      {/* 6. 操作 */}
      <div
        className={
          isInline
            ? "space-y-2"
            : "flex items-center gap-2 border-t border-line pt-3"
        }
      >
        <button
          type="button"
          onClick={runTest}
          disabled={testing}
          className={
            isInline ? `w-full ${btnSoft}` : `shrink-0 ${btnSoft}`
          }
        >
          {testing ? (
            <span className="inline-flex items-center gap-1.5">
              <svg
                className="h-3.5 w-3.5 animate-spin"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                />
              </svg>
              测试中…
            </span>
          ) : (
            "测试连接"
          )}
        </button>
        <button
          type="button"
          onClick={save}
          className={
            isInline ? `w-full ${btnPrimary}` : `flex-1 ${btnPrimary}`
          }
        >
          保存并使用
        </button>
      </div>
      {isInline && showEnabledHint && (
        <p className="text-sub text-accent">
          自定义 API 已启用（次数/冷却限制已解除）
        </p>
      )}
    </div>
  );
}
