import { lazy, Suspense, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import {
  loadTtsAudioUrl,
  saveTtsAudioUrl,
  TTS_VOICES,
  type ChatFontSize,
  type TtsSource,
  type TtsVoice,
} from "../lib/chatSettings";
import { fileToAvatarDataUrl, normalizeAvatar } from "../lib/avatar";
import { loadSearchApiKey, saveSearchApiKey } from "../lib/chatSettings";
import { LocalApiForm } from "./LocalApiForm";
import { NotionForm } from "./NotionForm";
import { McpSettings } from "./McpSettings";
import { PluginsPanel } from "./PluginsPage";
import {
  isKnowledgeContractEnabled,
  setKnowledgeContractEnabled,
} from "../lib/knowledge/flag";
import { NotionIcon } from "./ui";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneCardBody,
  ToneField,
  ToneInput,
  TonePageHeader,
  ToneSection,
  ToneSegmented,
  ToneSelect,
  ToneSettingRow,
  ToneSwitch,
} from "./tone";
import type { KnowledgeStoreMode } from "../lib/kbStore";

/** 实验视图按需加载：默认关闭时不进入设置页 chunk */
const KnowledgeContractPanel = lazy(async () => {
  const mod = await import("./KnowledgeContractPanel");
  return { default: mod.KnowledgeContractPanel };
});

/** 设置页是否展示「MCP 服务」与「插件与集成」卡片：当前按需求隐藏，实现保留 */
const SHOW_INTEGRATIONS = false;

/**
 * Agent 面板「设置」tab 的数据/回调集合。
 * 由 AIChat 构造并通过 AgentPanel 的 settings 属性传入（desktop/mobile 双渲染共用一份）。
 */
export interface AgentSettingsProps {
  pageId: number;
  canManage: boolean;
  hasCustom: boolean;
  botName: string;
  /** 当前自定义头像（未设置 = undefined，界面不渲染任何头像） */
  avatar?: string;
  onSetAvatar?: (v: string) => void;
  onClearAvatar?: () => void;
  /** 是否已配置 DeepSeek API Key（联网搜索依赖它） */
  deepseekReady?: boolean;
  chatFontSize?: ChatFontSize;
  onSetFontSize?: (v: ChatFontSize) => void;
  onCustomSaved: () => void;
  allowCustomApi?: boolean;
  /** TTS 总开关（默认关闭；关闭时隐藏消息「朗读」按钮） */
  ttsOn?: boolean;
  onToggleTts?: () => void;
  /** TTS 音色（voice 参数） */
  ttsVoice?: TtsVoice;
  onSetTtsVoice?: (v: TtsVoice) => void;
  /** TTS 来源（内置后端 / 第三方地址） */
  ttsSource?: TtsSource;
  onSetTtsSource?: (v: TtsSource) => void;
  /** 试听当前 TTS 配置（验证调用 + Live2D 口型） */
  onTestTts?: () => void;
  /** 知识库保存目标（auto/本地/Notion） */
  kbStoreMode?: KnowledgeStoreMode;
  onSetKbStoreMode?: (m: KnowledgeStoreMode) => void;
  /** 插件与集成：添加插件时回聊天页交给 Agent 创建 */
  onAsk?: (text: string) => void;
}

/** 分区图标（统一线性图标，颜色跟随文字） */
const SECTION_ICON: Record<string, ReactNode> = {
  api: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
      <path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2" />
    </svg>
  ),
  notion: <NotionIcon className="h-3.5 w-3.5" />,
  avatar: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M4.5 20a7.5 7.5 0 0115 0" />
    </svg>
  ),
  general: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </svg>
  ),
  search: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  ),
  plugin: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 01-.657.643 48.39 48.39 0 01-4.163-.3c.186 1.613.293 3.25.315 4.907a.656.656 0 01-.658.663v0c-.355 0-.676-.186-.959-.401a1.647 1.647 0 00-1.003-.349c-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .609.271.623.58.04.945.1 1.88.179 2.804" />
      <path d="M12 12h9m-9 0v9" />
    </svg>
  ),
  source: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a15 15 0 014 9 15 15 0 01-4 9 15 15 0 01-4-9 15 15 0 014-9z" />
    </svg>
  ),
  tts: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M11 5L6 9H3v6h3l5 4V5z" />
      <path d="M16 9a4 4 0 010 6M19 6a8 8 0 010 12" />
    </svg>
  ),
  mcp: (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 3v4M15 3v4" />
      <path d="M7 7h10v3.5a5 5 0 01-10 0V7z" />
      <path d="M12 15.5V21" />
    </svg>
  ),
};

/** 分区标题：图标 + 文案（图标只做定位，不抢标题层级） */
const sectionTitle = (icon: keyof typeof SECTION_ICON, title: string) => (
  <span className="flex items-center gap-2 text-fg">
    <span className="shrink-0 text-fg-faint">{SECTION_ICON[icon]}</span>
    {title}
  </span>
);

export function SettingsTab({
  pageId,
  canManage,
  hasCustom,
  botName,
  avatar,
  onSetAvatar,
  onClearAvatar,
  deepseekReady = false,
  chatFontSize = "base",
  onSetFontSize,
  onCustomSaved,
  allowCustomApi = true,
  ttsOn = false,
  onToggleTts,
  ttsVoice = "zh-CN-XiaoxiaoNeural",
  onSetTtsVoice,
  ttsSource = "backend",
  onSetTtsSource,
  onTestTts,
  onAsk,
}: AgentSettingsProps) {
  // 自定义模型开关：由 AIChat 统一管理（props 驱动，关闭后不再识别为自定义）；
  // 未传 props 时回退本地逻辑（兼容旧用法）
  // 头像：默认不设置（不展示）；上传图片自动压缩 128×128，或直接粘贴图片地址
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarUrl, setAvatarUrl] = useState("");
  const [avatarErr, setAvatarErr] = useState("");
  const [avatarBusy, setAvatarBusy] = useState(false);

  /** 选择图片：读取 → 居中裁切压缩 → 交给外层保存 */
  const onAvatarFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // 允许重复选择同一文件
    if (!file) return;
    setAvatarErr("");
    setAvatarBusy(true);
    try {
      onSetAvatar?.(await fileToAvatarDataUrl(file));
    } catch (err) {
      setAvatarErr(err instanceof Error ? err.message : "头像处理失败");
    } finally {
      setAvatarBusy(false);
    }
  };

  /** 粘贴图片地址：只接受 http(s) / 站内路径 */
  const applyAvatarUrl = () => {
    const v = normalizeAvatar(avatarUrl);
    if (!v) {
      setAvatarErr("请输入 http(s) 图片地址或站内路径");
      return;
    }
    setAvatarErr("");
    onSetAvatar?.(v);
    setAvatarUrl("");
  };
  // 音频 TTS（默认收起配置）：内置后端 / 第三方地址 / 音色 / 试听 / 音量
  const [ttsAudioUrl, setTtsAudioUrl] = useState(() => loadTtsAudioUrl());
  /** 搜索专用 Key（与模型 Key 分离；留空复用模型 Key） */
  const [searchApiKey, setSearchApiKey] = useState(() => loadSearchApiKey());
  // 统一知识视图（实验，默认关闭）：只读聚合，开关状态独立存储
  const [knowledgeContractOn, setKnowledgeContractOn] = useState(() =>
    isKnowledgeContractEnabled(),
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pb-safe sm:p-8">
      <div className="mx-auto w-full max-w-[46rem] space-y-6">
        <TonePageHeader
          title="设置"
          description="模型接入、对话与朗读偏好、云端同步都在这里调整；密钥与偏好只保存在本机。"
        />

        {/* 模型服务：管理员代配时只做说明，否则内联接入表单 */}
        <ToneSection title={sectionTitle("api", "模型服务")}>
          <ToneCard>
            <ToneCardBody>
              {canManage ? (
                <p className="m-0 rounded-[var(--tone-radius-md)] border border-line bg-[var(--tone-bg-subtle)] px-3 py-2.5 text-meta leading-relaxed text-fg-muted">
                  当前使用管理员在「AI 管理」中为「{botName}
                  」配置的默认模型，无需在本机填写。
                </p>
              ) : !allowCustomApi ? (
                <p className="m-0 rounded-[var(--tone-radius-md)] border border-line bg-[var(--tone-bg-subtle)] px-3 py-2.5 text-meta leading-relaxed text-fg-muted">
                  管理员已关闭访客自定义模型。
                </p>
              ) : (
                <LocalApiForm
                  pageId={pageId}
                  variant="inline"
                  showEnabledHint={hasCustom}
                  onSaved={onCustomSaved}
                />
              )}
            </ToneCardBody>
          </ToneCard>
        </ToneSection>

        {/* 搜索数据源：复用模型 Key，可单独指定搜索专用 Key */}
        <ToneSection title={sectionTitle("search", "搜索数据源")}>
          <ToneCard>
            <ToneCardBody>
              <div className="space-y-3">
                <ToneSettingRow
                  label="DeepSeek 搜索"
                  description={
                    deepseekReady
                      ? "联网搜索与网页正文抓取由 DeepSeek 官方 Search / Fetch 提供。"
                      : "未配置搜索 Key：联网搜索会退化为模型自身知识作答。"
                  }
                >
                  <ToneBadge tone={deepseekReady ? "success" : "warning"}>
                    {deepseekReady ? "已启用" : "未配置 Key"}
                  </ToneBadge>
                </ToneSettingRow>
                <ToneField
                  label="搜索专用 Key"
                  htmlFor="settings-search-key"
                  hint={
                    deepseekReady
                      ? "留空则复用模型 Key。"
                      : "可填专用 Key，或到「模型服务」选 DeepSeek 并填 Key。"
                  }
                >
                  <ToneInput
                    id="settings-search-key"
                    type="password"
                    value={searchApiKey}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="留空则复用模型 Key"
                    onChange={(e) => {
                      setSearchApiKey(e.target.value);
                      saveSearchApiKey(e.target.value);
                      window.dispatchEvent(
                        new CustomEvent("kimo:searchkey:changed"),
                      );
                    }}
                  />
                </ToneField>
              </div>
            </ToneCardBody>
          </ToneCard>
        </ToneSection>

        {/* 对话偏好：字号 / 朗读开关 / 朗读来源，开启后展开音色与试听 */}
        <ToneSection title={sectionTitle("general", "对话偏好")}>
          <ToneCard>
            <ToneCardBody>
              <ToneSettingRow
                label="对话字体"
                description="调整聊天消息正文字号，只影响本机显示。"
              >
                <ToneSegmented
                  value={chatFontSize}
                  label="对话字体"
                  onChange={(v) => onSetFontSize?.(v)}
                  options={[
                    { value: "sm", label: "小" },
                    { value: "base", label: "中" },
                    { value: "lg", label: "大" },
                  ]}
                />
              </ToneSettingRow>
              <ToneSettingRow
                label="朗读"
                description="在助手消息上显示「朗读」按钮。"
              >
                <ToneSwitch
                  checked={ttsOn}
                  onChange={() => onToggleTts?.()}
                  label="朗读"
                />
              </ToneSettingRow>
              <ToneSettingRow
                label="朗读来源"
                description="内置后端自动降级；第三方需填写地址模板。选择即开启朗读。"
              >
                <ToneSegmented
                  value={ttsSource}
                  label="朗读来源"
                  onChange={(v) => {
                    onSetTtsSource?.(v);
                    if (!ttsOn) onToggleTts?.();
                  }}
                  options={[
                    { value: "backend", label: "内置后端" },
                    { value: "thirdparty", label: "第三方地址" },
                  ]}
                />
              </ToneSettingRow>
            </ToneCardBody>
            {ttsOn && (
              <div className="space-y-4 border-t border-line px-5 pb-5 pt-4">
                {ttsSource === "thirdparty" && (
                  <ToneField
                    label="TTS 地址模板"
                    htmlFor="settings-tts-url"
                    hint="用 {text} 占位朗读文本，输入即保存。"
                  >
                    <ToneInput
                      id="settings-tts-url"
                      value={ttsAudioUrl}
                      placeholder="https://…/tts?text={text}"
                      onChange={(e) => {
                        setTtsAudioUrl(e.target.value);
                        saveTtsAudioUrl(e.target.value);
                      }}
                    />
                  </ToneField>
                )}
                <ToneField
                  label="音色"
                  htmlFor="settings-tts-voice"
                  hint="内置音源自动降级（自有 edge-tts → 有道 / Google），音色在后备音源下可能不生效。"
                >
                  <ToneSelect
                    id="settings-tts-voice"
                    value={ttsVoice}
                    onChange={(e) => onSetTtsVoice?.(e.target.value)}
                  >
                    {TTS_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </ToneSelect>
                </ToneField>
                <ToneButton
                  variant="secondary"
                  size="sm"
                  onClick={onTestTts}
                  className="w-full sm:w-auto"
                >
                  试听
                </ToneButton>
              </div>
            )}
          </ToneCard>
        </ToneSection>

        {/* 头像：默认不展示；可上传图片或粘贴图片地址，仅保存在本机 */}
        <ToneSection title={sectionTitle("avatar", "头像")}>
          <ToneCard>
            <ToneCardBody>
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <span className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-sunken">
                    {avatar ? (
                      <img
                        src={avatar}
                        alt="当前头像"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <svg
                        className="h-5 w-5 text-fg-muted"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="8.5" r="3.5" />
                        <path strokeLinecap="round" d="M4.5 20a7.5 7.5 0 0115 0" />
                      </svg>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="m-0 truncate text-sub font-medium text-fg">
                      {avatar ? "已设置自定义头像" : "未设置（默认不显示）"}
                    </p>
                    <p className="m-0 mt-1 text-meta leading-relaxed text-fg-muted">
                      图片仅保存在本机，会自动压缩为 128×128。
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ToneButton
                    variant="secondary"
                    size="sm"
                    loading={avatarBusy}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    上传图片
                  </ToneButton>
                  {avatar && (
                    <ToneButton
                      variant="ghost"
                      size="sm"
                      onClick={() => onClearAvatar?.()}
                    >
                      移除头像
                    </ToneButton>
                  )}
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={onAvatarFile}
                  />
                </div>
                <ToneField
                  label="图片地址"
                  htmlFor="settings-avatar-url"
                  error={avatarErr || undefined}
                  hint="支持 http(s) 图片地址或站内路径。"
                >
                  <ToneInput
                    id="settings-avatar-url"
                    value={avatarUrl}
                    placeholder="https://…"
                    onChange={(e) => {
                      setAvatarUrl(e.target.value);
                      setAvatarErr("");
                    }}
                    trailing={
                      <ToneButton
                        variant="ghost"
                        size="sm"
                        disabled={!avatarUrl.trim()}
                        onClick={applyAvatarUrl}
                      >
                        使用
                      </ToneButton>
                    }
                  />
                </ToneField>
              </div>
            </ToneCardBody>
          </ToneCard>
        </ToneSection>

        {/* 同步与数据：Notion 单个 Token 输入；连接后知识库/会话自动双向同步 */}
        <ToneSection title={sectionTitle("notion", "同步与数据")}>
          <ToneCard>
            <ToneCardBody>
              <div className="space-y-3">
                <NotionForm />
                <p className="m-0 flex items-start gap-2 text-meta leading-relaxed text-fg-muted">
                  <NotionIcon className="mt-0.5 h-3 w-3 shrink-0" />
                  <span className="min-w-0">
                    在 Notion 新建 Integration 并授权页面，把 Token
                    粘贴到上方即可。数据自动同步，密钥只保存在本机。
                  </span>
                </p>
              </div>
            </ToneCardBody>
          </ToneCard>
        </ToneSection>

        {/* 统一知识视图：只读聚合知识库/学习/复习卡/长期记忆；默认关闭 */}
        <ToneSection title={sectionTitle("source", "统一知识视图（实验）")}>
          <ToneCard>
            <ToneCardBody>
              <ToneSettingRow
                label="启用统一知识视图"
                description="只读聚合知识库、学习节点、复习卡与长期记忆；不改现有存储，关闭后完全回退。"
              >
                <ToneSwitch
                  checked={knowledgeContractOn}
                  label="启用统一知识视图"
                  onChange={(next) => {
                    setKnowledgeContractOn(next);
                    setKnowledgeContractEnabled(next);
                  }}
                />
              </ToneSettingRow>
            </ToneCardBody>
          </ToneCard>
          {knowledgeContractOn && (
            <Suspense
              fallback={
                <p className="m-0 text-meta text-fg-muted">
                  正在加载统一知识视图…
                </p>
              }
            >
              <KnowledgeContractPanel />
            </Suspense>
          )}
        </ToneSection>

        {/* MCP 服务与插件卡片：暂时隐藏，实现保留以便后续恢复 */}
        {SHOW_INTEGRATIONS && (
          <>
            <ToneSection title={sectionTitle("mcp", "MCP 扩展")}>
              <ToneCard>
                <ToneCardBody>
                  <McpSettings />
                </ToneCardBody>
              </ToneCard>
            </ToneSection>
            <ToneSection title={sectionTitle("plugin", "插件与集成")}>
              <ToneCard>
                <ToneCardBody>
                  <PluginsPanel compact onAsk={onAsk} />
                </ToneCardBody>
              </ToneCard>
            </ToneSection>
          </>
        )}
      </div>
    </div>
  );
}
