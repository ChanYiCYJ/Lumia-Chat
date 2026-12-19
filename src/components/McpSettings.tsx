/**
 * 设置页「MCP 服务」：内置三套预设 + 自定义服务
 * ------------------------------------------------------------------
 * 折叠式列表：一行一个服务，展开后填地址/凭据、复制本地桥接命令、测试连接。
 * 配置与工具目录都存本机，Agent 插件（mcpPlugin）据此动态挂载工具。
 */
import { useMemo, useState } from "react";
import { useToast } from "../lib/toast";
import {
  availablePresets,
  loadMcpCatalog,
  loadMcpServers,
  newCustomServer,
  removeMcpServer,
  saveMcpServers,
  serverFromPreset,
  setMcpCatalogEntry,
  upsertMcpServer,
} from "../lib/mcp/store";
import { mcpListTools } from "../lib/mcp/client";
import { buildStartCommand, mcpPreset } from "../lib/mcp/presets";
import type { McpServerConfig } from "../lib/mcp/types";
import {
  ToneBadge,
  ToneButton,
  ToneEmptyState,
  ToneField,
  ToneInput,
  ToneSelect,
  ToneTextarea,
} from "./tone";

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function headersText(headers?: Record<string, string>): string {
  return Object.entries(headers || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

export function McpSettings() {
  const { toast, success } = useToast();
  const [servers, setServers] = useState<McpServerConfig[]>(loadMcpServers);
  const [catalog, setCatalog] = useState(loadMcpCatalog);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [headersDraft, setHeadersDraft] = useState("");
  const remaining = useMemo(() => availablePresets(servers), [servers]);

  const patch = (id: string, p: Partial<McpServerConfig>) => {
    const list = servers.map((s) => (s.id === id ? { ...s, ...p } : s));
    saveMcpServers(list);
    setServers(list);
  };

  const add = (presetId?: string) => {
    const server = presetId ? serverFromPreset(presetId) : newCustomServer();
    if (!server) return;
    setServers(upsertMcpServer(server));
    setOpenId(server.id);
    setHeadersDraft("");
    setConfirmId(null);
  };

  const del = (id: string) => {
    setServers(removeMcpServer(id));
    setCatalog(loadMcpCatalog());
    setOpenId((cur) => (cur === id ? null : cur));
    setConfirmId(null);
    toast("已删除 MCP 服务");
  };

  const test = async (server: McpServerConfig) => {
    if (!server.url.trim()) {
      toast("请先填写服务地址", "error");
      return;
    }
    setBusyId(server.id);
    try {
      const tools = await mcpListTools(server);
      setCatalog(setMcpCatalogEntry(server.id, { tools, at: Date.now() }));
      success(
        tools.length
          ? `已连接 ${server.name}：${tools.length} 个工具`
          : `${server.name} 已连接，但没有工具`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "连接失败";
      setCatalog(
        setMcpCatalogEntry(server.id, {
          tools: [],
          at: Date.now(),
          error: msg,
        }),
      );
      toast(msg, "error");
    } finally {
      setBusyId(null);
    }
  };

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1600);
    } catch {
      toast("复制失败，可手动选中命令复制", "error");
    }
  };

  return (
    <div className="space-y-4">
      <p className="m-0 text-meta leading-relaxed text-fg-muted">
        把墨墨背单词、微信读书、Microsoft To Do 等 MCP 服务的工具接给 Agent。三者都是本地
        stdio 服务，展开后会生成一行{" "}
        <span className="rounded-[var(--tone-radius-sm)] bg-[var(--tone-bg-subtle)] px-1 py-px font-mono text-meta text-fg">
          supergateway
        </span>{" "}
        启动命令，跑起来再点「测试连接」。
      </p>

      {servers.length === 0 && (
        <ToneEmptyState
          compact
          title="还没有 MCP 服务"
          description="从下方选择一个预设开始接入。"
        />
      )}

      <div className="space-y-2">
        {servers.map((server) => {
          const preset = mcpPreset(server.preset);
          const state = catalog[server.id];
          const tools = state?.tools || [];
          const open = openId === server.id;
          const busy = busyId === server.id;
          const cmd = preset ? buildStartCommand(preset, server.env || {}) : "";
          return (
            <div
              key={server.id}
              className="overflow-hidden rounded-[var(--tone-radius-md)] border border-line bg-surface"
            >
              <button
                type="button"
                onClick={() => {
                  setOpenId(open ? null : server.id);
                  setConfirmId(null);
                  if (!open) setHeadersDraft(headersText(server.headers));
                }}
                aria-expanded={open}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-[var(--tone-bg-hover)]"
              >
                <span className="min-w-0 flex-1 truncate text-sub font-medium text-fg">
                  {server.name}
                </span>
                {state?.error ? (
                  <ToneBadge tone="destructive" className="shrink-0">
                    连接失败
                  </ToneBadge>
                ) : tools.length ? (
                  <ToneBadge tone="success" className="shrink-0">
                    {tools.length} 工具
                  </ToneBadge>
                ) : (
                  <ToneBadge tone="neutral" className="shrink-0">
                    未连接
                  </ToneBadge>
                )}
                {!server.enabled && (
                  <ToneBadge tone="neutral" className="shrink-0">
                    已停用
                  </ToneBadge>
                )}
                <svg
                  className={
                    "h-3 w-3 shrink-0 text-fg-faint transition-transform " +
                    (open ? "rotate-90" : "")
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
                    d="M9 5l7 7-7 7"
                  />
                </svg>
              </button>

              {open && (
                <div className="space-y-4 border-t border-line px-3 py-4">
                  {preset && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 text-meta text-fg-muted">
                          {preset.desc} · 端口 {preset.port}
                        </span>
                        <a
                          href={`https://github.com/${preset.repo}`}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 text-meta text-fg-muted underline-offset-2 transition-colors hover:text-fg hover:underline"
                        >
                          文档 ↗
                        </a>
                      </div>

                      {preset.fields.map((f) => (
                        <ToneField
                          key={f.key}
                          label={f.label}
                          hint={f.hint}
                          htmlFor={`${server.id}-env-${f.key}`}
                        >
                          <ToneInput
                            id={`${server.id}-env-${f.key}`}
                            type={f.secret ? "password" : "text"}
                            autoComplete="off"
                            spellCheck={false}
                            value={server.env?.[f.key] || ""}
                            placeholder={f.placeholder}
                            onChange={(e) =>
                              patch(server.id, {
                                env: { ...server.env, [f.key]: e.target.value },
                              })
                            }
                          />
                        </ToneField>
                      ))}

                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-meta font-medium text-fg-muted">
                            本地启动命令
                          </span>
                          <ToneButton
                            variant="ghost"
                            size="xs"
                            onClick={() => void copy(server.id, cmd)}
                          >
                            {copied === server.id ? "已复制" : "复制"}
                          </ToneButton>
                        </div>
                        <pre className="m-0 max-h-36 overflow-auto rounded-[var(--tone-radius-md)] border border-line bg-[var(--tone-bg-subtle)] p-2.5 font-mono text-meta leading-relaxed text-fg-muted [overflow-wrap:anywhere] [white-space:pre-wrap]">
                          {cmd}
                        </pre>
                        <ul className="m-0 list-none space-y-1 p-0">
                          {preset.notes.map((n) => (
                            <li
                              key={n}
                              className="text-meta leading-relaxed text-fg-muted"
                            >
                              · {n}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[7rem_1fr]">
                    <ToneField label="传输方式" htmlFor={`${server.id}-transport`}>
                      <ToneSelect
                        id={`${server.id}-transport`}
                        value={server.transport}
                        onChange={(e) =>
                          patch(server.id, {
                            transport: e.target.value as "http" | "sse",
                          })
                        }
                      >
                        <option value="sse">SSE</option>
                        <option value="http">HTTP</option>
                      </ToneSelect>
                    </ToneField>
                    <ToneField label="服务地址" htmlFor={`${server.id}-url`}>
                      <ToneInput
                        id={`${server.id}-url`}
                        value={server.url}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={
                          server.transport === "sse"
                            ? `http://localhost:${preset?.port ?? 8792}/sse`
                            : "https://example.com/mcp"
                        }
                        onChange={(e) =>
                          patch(server.id, { url: e.target.value })
                        }
                      />
                    </ToneField>
                  </div>

                  <ToneField
                    label="请求头"
                    htmlFor={`${server.id}-headers`}
                    hint="可选，每行 Key: Value；SSE 不支持自定义头。"
                  >
                    <ToneTextarea
                      id={`${server.id}-headers`}
                      value={headersDraft}
                      rows={2}
                      placeholder="Authorization: Bearer …"
                      onChange={(e) => {
                        setHeadersDraft(e.target.value);
                        patch(server.id, {
                          headers: parseHeaders(e.target.value),
                        });
                      }}
                    />
                  </ToneField>

                  {(tools.length > 0 || state?.error) && (
                    <div className="space-y-2">
                      {state?.error && (
                        <p
                          role="alert"
                          className="m-0 text-meta leading-relaxed text-danger"
                        >
                          {state.error}
                        </p>
                      )}
                      {tools.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {tools.slice(0, 12).map((t) => (
                            <span
                              key={t.name}
                              title={t.description || t.name}
                              className="max-w-full truncate rounded-full border border-line bg-[var(--tone-bg-subtle)] px-2 py-0.5 text-meta text-fg-muted"
                            >
                              {t.name}
                            </span>
                          ))}
                          {tools.length > 12 && (
                            <span className="rounded-full border border-line bg-[var(--tone-bg-subtle)] px-2 py-0.5 text-meta text-fg-muted">
                              +{tools.length - 12}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <ToneButton
                      variant="primary"
                      size="sm"
                      loading={busy}
                      onClick={() => void test(server)}
                    >
                      测试连接
                    </ToneButton>
                    <ToneButton
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        patch(server.id, { enabled: !server.enabled })
                      }
                    >
                      {server.enabled ? "停用" : "启用"}
                    </ToneButton>
                    <span className="ml-auto flex items-center gap-2">
                      {confirmId === server.id ? (
                        <>
                          <ToneButton
                            variant="destructive"
                            size="sm"
                            onClick={() => del(server.id)}
                          >
                            确认删除
                          </ToneButton>
                          <ToneButton
                            variant="ghost"
                            size="sm"
                            onClick={() => setConfirmId(null)}
                          >
                            取消
                          </ToneButton>
                        </>
                      ) : (
                        <ToneButton
                          variant="ghost"
                          size="sm"
                          className="text-danger"
                          onClick={() => setConfirmId(server.id)}
                        >
                          删除
                        </ToneButton>
                      )}
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-2">
        {remaining.map((p) => (
          <ToneButton
            key={p.id}
            variant="secondary"
            size="xs"
            title={p.desc}
            onClick={() => add(p.id)}
          >
            + {p.name}
          </ToneButton>
        ))}
        <ToneButton variant="ghost" size="xs" onClick={() => add()}>
          + 自定义
        </ToneButton>
      </div>
    </div>
  );
}
