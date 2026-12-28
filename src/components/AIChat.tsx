import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  memo,
  lazy,
  Suspense,
} from "react";
import { createPortal } from "react-dom";
import { AppLink } from "../lib/nav";
import type { AIChatConfig, Page } from "../lib/types";
import { useSite } from "../lib/site";
import { setPageFavicon } from "../lib/api";
import { useTheme } from "../lib/theme";
import {
  searchAI,
  fetchWebpage,
  searchWithCache,
  readSearchCache,
  writeSearchCache,
  webSearchWithContent,
  isContentBlocked,
  filterSensitiveResults,
  getLastSearchError,
} from "../lib/search";
import type { SearchResult } from "../lib/search";
import { todayStr } from "../lib/searchApi";
import {
  isDeepseekEndpoint,
  setDeepseekKeyProvider,
} from "../lib/deepseekSearch";
import { runSearchAgent, formatSearchContext } from "../lib/searchAgent";
import type { SearchAgentResult } from "../lib/searchAgent";
import type { SearchProgress } from "../lib/searchPlanner";
import {
  hashMessage,
  saveFeedbackEntry,
  loadFeedback,
  getRating,
  extractPositivePattern,
  extractNegativePattern,
} from "../lib/feedback";
import { applyFeedbackToSearch } from "../lib/searchPlanner";
import { detectQueryType, detectQueryLang } from "../lib/search";
import {
  SITE_DOC_TEXT,
  isSiteDocQuery,
  isKnowledgeFusionQuery,
} from "../lib/siteDoc";
import {
  FusionMarkdownLazy,
  isFusionMarkdownLoaded,
  preloadFusionMarkdown,
} from "../lib/FusionMarkdownLazy";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  isNotionQuery,
  isPersonalKnowledgeQuery,
  fetchNotionContext,
  loadNotionCfg,
  hasNotionCfg,
  loadNotionDbId,
  queryNotionDatabase,
  buildNotionDbContext,
} from "../lib/notion";
import {
  parseKbTool,
  saveKbEntry,
  detectKbSaveIntent,
  loadKbEntries,
  formatKbEntriesForContext,
} from "../lib/kb";
import { getLocalCfg, type LocalAIConfig } from "../lib/localCfg";
import {
  loadKbStoreMode,
  saveKbStoreMode,
  saveKbEntrySmart,
  deleteKbEntrySmart,
  type KnowledgeStoreMode,
} from "../lib/kbStore";
import {
  queueBackupSync,
  flushBackupSync,
  syncOnRefresh,
  subscribeBackupSync,
  serializeBackup,
  type BackupSyncStatus,
} from "../lib/backupSync";
import { notifyStorageError, onStorageError } from "../lib/storageGuard";
import {
  mergeEffCfg,
  hasLocalApi,
  loadAgentNativeTools,
  loadSearchApiKey,
  loadChatFontSize,
  loadLegacyDepth,
  loadMemory,
  saveMemory,
  saveChatFontSize,
  compressMemory,
  loadPersonaKnowledge,
  savePersonaKnowledge,
  loadTtsAudioUrl,
  loadTtsOn,
  saveTtsOn,
  loadTtsVolume,
  ttsVolumeValue,
  loadTtsVoice,
  saveTtsVoice,
  loadTtsSource,
  saveTtsSource,
  resolveTtsAudioUrl,
  type TtsSource,
  type TtsVolume,
  type TtsVoice,
  type ChatFontSize,
} from "../lib/chatSettings";
import { clearAvatar, loadAvatar, saveAvatar } from "../lib/avatar";
import { LocalApiModal } from "./LocalApiModal";
import { LocalApiForm } from "./LocalApiForm";
import { ArticleComposerModal } from "./ArticleComposerModal";
import { PowerlineFooter } from "./PowerlineFooter";
import { StudyChatCard } from "./StudyChatCard";
import { LearningCard } from "./LearningCard";
import {
  adoptLegacyLearning,
  endLearning,
  formatLearningSummary,
  learningSummary,
  setLearningConversation,
  useLearningState,
} from "../lib/learning/session";
import { initLearningLive2dBridge } from "../lib/learning/live2dBridge";
import {
  cardFromToolResult,
  errorFromToolResult,
  isStudyCardTool,
  pendingCardForTool,
  reviveStudyCards,
  type StudyChatCardRef,
} from "../lib/studyChat";
import type { ActivityItem } from "./AgentActivityCard";
import { extractSourceLinks } from "../lib/messageCards";
// 懒加载：AgentPanel / PluginsPage / StudyWorkspace 只在用户打开对应面板时下载，
// 主包不再为它们付出首屏代价；memo 仍配合稳定 props 避免无谓重渲染。
const LazyAgentPanel = lazy(() =>
  import("./AgentPanel").then((m) => ({ default: m.AgentPanel })),
);
const MemoAgentPanel = memo(LazyAgentPanel);
/** 生成式 UI 渲染器按需加载：主包不为 OpenUI 运行时付出首屏成本 */
const LazyGenerativeUI = lazy(() => import("./GenerativeUIBlock"));
const LazyStudyWorkspace = lazy(() =>
  import("./StudyWorkspace").then((m) => ({ default: m.StudyWorkspace })),
);
// 统一工作区：按需加载（进入工作区才下载）
const LazyWorkspaceView = lazy(() =>
  import("./workspace/WorkspaceView").then((m) => ({ default: m.WorkspaceView })),
);
import {
  clearSessionArtifacts,
  formatArtifactsBrief,
  listArtifacts,
  migrateArtifactsFromSearchCache,
  removeArtifact,
  upsertArtifact,
  type Artifact,
  type ArtifactKind,
  type BrowseArtifactInput,
} from "../lib/artifacts";
// 会话导图：数据/合并/持久化都在 lib/workspace（两种 UI 分支共用），这里只做会话生命周期接线
import { syncTurnToMindmap } from "../lib/workspace/mindmapSync";
import { removeMindMap } from "../lib/workspace/mindmap";
import type { WorkspaceItem } from "../lib/workspace/types";
// Agent 运行时（pi-agent-core / 插件 / checkpoint / 标签桥）改为按需加载：
// 空会话与纯文本对话都不下载，首次发送或原生工具通道启用时才加载。
// 类型只在编译期存在（verbatimModuleSyntax 下必须用 import type），不产生运行时依赖。
import type { RunAgentResult } from "../lib/agent/piRunner";
// 编排层是纯判定逻辑（不依赖 pi-agent-core，体量很小）：每轮都要算 P1 Shadow 与 P2 策略，
// 因此保持静态引入，避免为纯文本对话额外拉一次 chunk。
import {
  completeShadow,
  decideTurnPolicy,
  formatTransitions,
  isOrchestratorV2Enabled,
  loadCallsPerTurnOverride,
  looksEmptyResult,
  planShadow,
  toContextTrace,
  toPolicyTrace,
} from "../lib/agent/orchestrator";
import { KbPicker } from "./KbPicker";
import { ChatPreferences } from "./ChatPreferences";
import {
  detectEmotion,
  detectReplyEmotion,
  characterNameOf,
  parseEmotionTag,
  persistResolvedLive2dModel,
  resolveLive2dModel,
  stripEmotionTag,
  type Emotion,
} from "../lib/live2d";
import {
  applyActionCommands,
  dispose as disposeLive2d,
  emitLive2dState,
  getState,
  loadModel,
  preloadLive2dCore,
  prepareSpeaking,
  setEmotion as applyL2dModelEmotion,
  setLive2dBusy,
  speakAudio,
  speakAudioBuffer,
  stopSpeaking,
  subscribe,
} from "../lib/live2dCore";
import { subscribeAvatarEvents } from "../lib/avatarEvents";
import {
  bindChatCharacter,
  rebindChatCharacter,
  resolveChatCharacter,
} from "../lib/character/chatBinding";
/** 浏览器内置语音兼底：后端 TTS 不可用（如 502 / 网络被拦）时仍能出声。 */
function stopBrowserSpeak() {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* 环境不支持时忽略 */
  }
}
function speakWithBrowser(
  text: string,
  opts: { volume?: number; onEnd?: () => void },
): boolean {
  try {
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      opts.onEnd?.();
      return false;
    }
    stopBrowserSpeak();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    u.volume = Math.max(0, Math.min(1, opts.volume ?? 0.8));
    const zh = synth
      .getVoices()
      .find((v) => (v.lang || "").toLowerCase().startsWith("zh"));
    if (zh) u.voice = zh;
    const done = () => opts.onEnd?.();
    u.onend = done;
    u.onerror = done;
    synth.speak(u);
    return true;
  } catch {
    opts.onEnd?.();
    return false;
  }
}
import { cleanTtsText, getTtsAudio } from "../lib/ttsCache";
import {
  buildLorePrompt,
  loadLore,
  loadLoreToKb,
  loadPersonaMode,
  loreSearchQuery,
  loreToText,
  saveLore,
  type Live2dLore,
  type Live2dLoreDraft,
  type Live2dPersonaMode,
} from "../lib/live2dLore";
import { parseDelta, resolveMaxTokens } from "../lib/providerPresets";
import { completeText } from "../lib/complete";
import type { AgentSettingsProps } from "./SettingsTab";
import { useToast } from "../lib/toast";
import { Live2DBackground } from "./Live2DBackground";
import { Live2DInteractionCapsules } from "./Live2DInteractionCapsules";
import { Live2DMessageComposer } from "./Live2DMessageComposer";
import { Live2DReviewPanel } from "./Live2DReviewPanel";
import {
  createCharacterAgentInteractionSource,
  createCharacterInteractionMachine,
} from "../lib/character/interaction";
import { ConsentPage } from "./ConsentPage";
import {
  buildChatContext,
  CHAT_CONTEXT_BUDGET,
} from "../lib/context/messages";
import { logContextDiagnostic } from "../lib/context/diagnostics";
import {
  buildChoiceInstruction,
  clearPendingChoice,
  contentFingerprint,
  isPendingChoiceApplicable,
  loadPendingChoice,
  parseChoicesFromText,
  resolveChoiceInput,
  savePendingChoice,
  type ChoiceOption,
} from "../lib/context/interaction";
import {
  buildMemorySection,
  ingestUserMemory,
  selectRelevantMemory,
} from "../lib/context/memory";
import { completeTurn, createTurn, newId } from "../lib/context/turns";
import {
  compactGenUIForContext,
  sanitizeGenUIText,
  splitGenUIMessage,
  stripGenUIBlocks,
} from "../lib/genui/protocol";
import type { GenUIActionEvent } from "../lib/genui/types";
import { runGenUIAction } from "../lib/genui/actionRunner";

interface Message {
  role: "user" | "assistant";
  content: string;
  /** 单条消息唯一标识（turnId 关联同一轮的输入与回复） */
  id?: string;
  turnId?: string;
  /** 附加的知识库条目（对话中以卡片展示，AI 上下文仍会注入内容） */
  attachments?: { id: string; title: string; content: string }[];
  /** 学习卡片（课件/练习/复习/路线）：只存引用，内容实时从学习库读取 */
  studyCards?: StudyChatCardRef[];
  /** 生成失败：在原消息位置展示错误与重试入口（不参与 AI 上下文） */
  error?: boolean;
  /** 失败归类：鉴权失败时错误块直接给「打开设置」 */
  errorKind?: ChatErrorKind;
}

/**
 * 从 AI 回复显示文本中过滤工具指令（[SEARCH:] / [BROWSE:] / [EDIT:] / [KB-*] 等），
 * 它们由 toolCalls 小卡片承载展示，避免在消息里露出原始标记。
 */
import { stripToolCmds } from "../lib/toolCmds";
import { describeChatError, type ChatErrorKind } from "../lib/chatError";
import { ThinkingBlock } from "./ThinkingBlock";
import { loadThinkingMs, saveThinkingMs } from "./thinkingCache";
// 性能优化：低性能设备检测 + 流式更新节流（同一帧/短窗口内合并多次 chunk 更新）
import {
  createStreamThrottle,
  isLowPerfDevice,
  trackAICall,
} from "../lib/perf";
// skill 模块化提示词：每个功能一个独立提示词段，按轮次 just-in-time 组装 system
import { assembleSystem } from "../lib/skills";
// 多模型角色路由（单模型时回落 primary，行为不变）
import { resolveModelRoles, routeModel } from "../lib/modelRouter";
// auto-knowledge 人格笔记：Mem0 风格实体抽取/去重
import { mergePersonaNote } from "../lib/persona";

interface Session {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  /** 最近一次消息变更时间：会话列表用于展示活跃时间（旧数据缺省时回落到 createdAt） */
  updatedAt?: number;
}

/**
 * 消息 Markdown 渲染（memo 化）：
 * 性能优化——流式生成/长会话时仅最后一条消息内容变化，其余消息的 ReactMarkdown
 * 解析（含 rehype-highlight）每次父组件重渲染都会重复执行；抽成 memo 后，
 * content 未变的消息直接复用上一次解析结果，避免长对话/流式下反复高亮渲染卡顿。
 */
/**
 * 消息 Markdown 渲染（memo 化）：
 * 性能优化——流式生成/长会话时仅最后一条消息内容变化，其余消息的 ReactMarkdown
 * 解析（含 rehype-highlight）每次父组件重渲染都会重复执行；抽成 memo 后，
 * content 未变的消息直接复用上一次解析结果，避免长对话/流式下反复高亮渲染卡顿。
 * 渲染能力委托给 FusionMarkdown（支持 <details> 折叠块 + emoji callout + notion:// 链接）。
 */
const MarkdownContent = memo(function MarkdownContent({
  content,
  fallback,
}: {
  content: string;
  fallback: string;
}) {
  const cleaned = stripToolCmds(content) || fallback;
  return <FusionMarkdownLazy content={cleaned} />;
});

/**
 * 角色设定档案生成中的加载卡片（列表上方，阻止聊天）
 */
const LoreLoadingCard = memo(function LoreLoadingCard({
  modelName,
}: {
  modelName: string;
}) {
  return (
    <div className="mb-3 flex items-center gap-3 rounded-card border border-line bg-surface p-3.5">
      <span className="grid h-9 w-9 shrink-0 place-content-center rounded-full bg-gray-100 dark:bg-gray-700">
        <svg
          className="h-4 w-4 animate-spin text-gray-500 dark:text-gray-400"
          viewBox="0 0 24 24"
          fill="none"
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
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-700 dark:text-gray-200">
          正在为「{modelName}」深度整理角色设定…
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-fg-faint">
          将结合网络搜索资料与深度思考，生成完整的人物世界观·人格档案（世界观 /
          性格 / 人物资料 / 朋友关系），期间暂不能发送消息
        </p>
      </div>
    </div>
  );
});

/** 工具调用卡片（挂到 AI 消息底部，可点击打开 Agent 面板） */
interface ChatToolCall {
  msgIdx: number;
  type: string;
  detail: string;
  tab?: "kb" | "edit" | "settings" | "artifacts" | "live2d";
  /** 原生工具调用的 id（tool_execution_start/end 配对，用于把卡片从生成中改为完成） */
  toolCallId?: string;
  /** 浏览/搜索关键词（点击卡片时传给 Agent 面板触发 AI 搜索） */
  query?: string;
  /** 文章后台生成中（卡片显示「生成中…」） */
  pending?: boolean;
  /** 所属会话 id（刷新后按会话恢复工具卡历史） */
  sessionId?: string;
  /** 关联产物（工具执行完成后回填，卡片直接展示标题/字数/来源并可一键打开） */
  artifactId?: string;
  artifactKind?: ArtifactKind;
  artifactTitle?: string;
  chars?: number;
  sourceCount?: number;
}

/** 稳定空数组：工具卡为空的消息传同一引用（避免每次渲染新建 [] 击穿 MessageItem memo） */

/** 工具调用不再在消息内渲染卡片（减少刷屏）：保留类型供双通道去重/日志使用 */

/** 消息列表内不再展示工具调用卡片 */

/** 原生工具 → 工具卡展示（type 用于文案/配色，tab 决定点击打开哪个面板）
 *  映射由各插件自己声明（agent/plugins/*Plugin.ts 的 ui 字段），这里不再硬编码。 */

/**
 * 单条消息（memo 化）：性能优化——
 * 流式生成/长会话时父组件每次重渲染都会重建整条消息 DOM（头像/附件/工具卡/操作按钮等）。
 * 抽成 memo 后，仅 content 变化的最后一条消息重渲染，其余消息直接跳过协调；
 * 同时把工具卡预计算好传入（toolCalls 数组引用稳定），进一步减少父组件的重复过滤开销。
 * 流式中的最后一条用纯文本渲染（不做 ReactMarkdown/语法高亮），完成后切换完整 Markdown。
 */
/** 折叠阈值（约 8 行）：只有超过这个高度的 AI 消息才显示「展开全文」 */
const COLLAPSE_MAX_H = 176;

/**
 * 沉浸对话里的长消息折叠。
 * 每条消息各自持有一份状态；折叠只限制视觉高度，内容始终完整保留。
 * 展开/收起用 max-height 过渡，chevron 同步旋转；流式期间不显示入口，避免闪动。
 */
function CollapsibleBody({
  enabled,
  streaming,
  children,
}: {
  enabled: boolean;
  streaming: boolean;
  children: React.ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const el = innerRef.current;
    if (!el) return;
    const measure = () => {
      setOverflowing(el.scrollHeight > COLLAPSE_MAX_H + 16);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled, streaming]);

  // 收起时回到消息开头，避免下次展开或折叠预览停留在上一次的阅读位置。
  useEffect(() => {
    if (!expanded && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [expanded]);

  if (!enabled) return <>{children}</>;

  const clamped = overflowing && !expanded;

  return (
    <div>
      <div
        ref={scrollRef}
        className={
          "transition-[max-height] duration-[var(--dur-base)] ease-[cubic-bezier(.22,1,.36,1)] " +
          (clamped ? "overflow-hidden" : "overflow-visible")
        }
        style={{
          // 展开后不再让正文自己滚动（否则与外层消息区形成嵌套滚动，
          // 滚轮落在正文上只会滚内层，外层看似"滚不动/跳动"）；
          // 统一交给外层消息区滚动，滚动只有一个scroll容器。
          maxHeight: clamped ? COLLAPSE_MAX_H : undefined,
        }}
      >
        <div ref={innerRef}>{children}</div>
      </div>
      {overflowing && !streaming && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-fg-muted transition-colors duration-[var(--dur-quick)] hover:text-fg"
          aria-expanded={expanded}
        >
          {expanded ? "收起" : "展开全文"}
          <svg
            className={
              "h-3 w-3 transition-transform duration-[var(--dur-base)] " +
              (expanded ? "rotate-180" : "")
            }
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M19.5 8.25l-7.5 7.5-7.5-7.5"
            />
          </svg>
        </button>
      )}
    </div>
  );
}

/** 命中 OpenUI 围栏 / 裸 DSL 才需要改写；普通聊天文本原样返回，避免无谓的格式变化 */
const GENUI_ARTIFACT_HINT =
  /```[ \t]*(?:openui(?:-lang)?|oui)|(^|\n)[ \t]*(?:openui[ \t]+)?[A-Za-z_][\w.]*[ \t]*=[ \t]*[A-Z][\w.]*[ \t]*\(/;

/** 生成式 UI：正文只保留人话（围栏 / 裸 DSL / 截断围栏都不能上屏） */
function textOnly(raw: string): string {
  return GENUI_ARTIFACT_HINT.test(raw) ? sanitizeGenUIText(raw) : raw;
}

const MessageItem = memo(function MessageItem({
  m,
  index,
  isStreamingMsg,
  avatar,
  botName,
  fontSizeCls,
  onOpenAgent,
  feedbackRating,
  onFeedback,
  busy,
  sessionId,
  onStudyAsk,
  onOpenStudy,
  collapsible,
  bubble,
  onRetry,
  onOpenSettings,
  thinkingMs,
  thinkingStreaming,
  choiceOptions,
  onChooseOption,
  conversationId,
  onGenUIAction,
  inCard,
}: {
  m: Message;
  index: number;
  isStreamingMsg: boolean;
  avatar?: string;
  botName: string;
  fontSizeCls: string;
  onOpenAgent: (url: string | undefined) => void;
  feedbackRating: 0 | 1 | -1;
  onFeedback: (index: number, rating: 1 | -1) => void;
  /** 正在生成回复：卡片动作暂时禁用 */
  busy: boolean;
  /** 当前会话 id（草稿卡保存时记录来源） */
  sessionId: string;
  /** 学习卡片动作（回到对话发一条请求） */
  onStudyAsk: (text: string) => void;
  /** 打开学习库（AI 后台数据） */
  onOpenStudy: (subjectId?: string) => void;
  /** Live2D 沉浸对话：长回复默认折叠，点击「展开全文」查看 */
  collapsible?: boolean;
  /** Live2D 沉浸对话：AI 消息使用轻盈气泡承载，与角色区分层次 */
  bubble?: boolean;
  /** 失败消息的重试入口 */
  onRetry?: (index: number) => void;
  /** 失败消息的「打开设置」入口（仅鉴权类失败出现） */
  onOpenSettings?: () => void;
  /** 思考耗时（毫秒）：用于「已思考 N 秒」状态行（正文一律不展示） */
  thinkingMs?: number;
  /** 该条消息的思考是否仍在流式进行 */
  thinkingStreaming?: boolean;
  /** 最近一条助手消息给出的结构化选项（点击等同发送选项字母） */
  choiceOptions?: ChoiceOption[];
  onChooseOption?: (id: string) => void;
  /** 生成式 UI 动作（保存 Anki / 评分 / 打开学习资料） */
  conversationId: number;
  onGenUIAction?: (event: GenUIActionEvent) => void;
  /** Live2D 悬浮消息卡内展示：不重复头像，交给容器控制留白 */
  inCard?: boolean;
}) {
  /** 回复中的链接（≥2 时渲染「参考来源」卡；流式中不解析，避免每帧扫描） */
  const sourceLinks = useMemo(
    () =>
      m.role === "assistant" && !isStreamingMsg
        ? extractSourceLinks(
            stripGenUIBlocks(stripToolCmds(stripEmotionTag(m.content))),
            4,
          )
        : [],
    [m.role, isStreamingMsg, m.content],
  );
  /** 生成式 UI：按 \`\`\`openui 代码块切分「文字 + 交互界面」 */
  const bodyParts = useMemo(
    () => splitGenUIMessage(m.content),
    [m.content],
  );
  return (
    <div
      data-message-id={m.id || undefined}
      className={`group flex chat-message-enter gap-3 ${
        inCard ? "py-0" : bubble ? "py-2" : "py-4 sm:py-5"
      } ${m.role === "user" ? "justify-end" : ""}`}
    >
      {m.role === "assistant" && avatar && !inCard && (
        <img
          src={avatar}
          alt={botName}
          className="mt-0.5 h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-line/60"
        />
      )}
      <div
        className={`min-w-0 ${
          m.role === "user"
            ? `max-w-[85%] break-words rounded-[20px] rounded-br-md bg-accent-soft px-4 py-2.5 leading-[1.75] text-fg sm:max-w-[68%] ${fontSizeCls}`
            : `min-w-0 max-w-[72ch] flex-1 break-words leading-[1.75] text-fg ${fontSizeCls} ${
                bubble && !inCard
                  ? "rounded-[18px] rounded-tl-md border border-line/60 bg-surface px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
                  : ""
              }`
        }`}
      >
        {m.role === "assistant" && (thinkingStreaming || thinkingMs) && (
          <ThinkingBlock
            streaming={thinkingStreaming}
            durationMs={thinkingMs}
            className="mb-1.5"
          />
        )}
        {m.role === "assistant" ? (
          m.error ? null : (
            <CollapsibleBody enabled={!!collapsible} streaming={isStreamingMsg}>
              {bodyParts.hasGenUI ? (
                <div className="space-y-3">
                  {bodyParts.segments.map((segment, si) =>
                    segment.kind === "text" ? (
                      <div className="chat-md" key={`text-${si}`}>
                        {isStreamingMsg ? (
                          <span className="whitespace-pre-wrap">
                            {stripToolCmds(stripEmotionTag(textOnly(segment.text)))}
                            {si === bodyParts.segments.length - 1 && (
                              <span className="stream-caret" aria-hidden="true" />
                            )}
                          </span>
                        ) : (
                          <MarkdownContent content={textOnly(segment.text)} fallback="" />
                        )}
                      </div>
                    ) : (
                      <Suspense
                        key={`genui-${si}`}
                        fallback={
                          <div className="my-1 rounded-lg border border-line/70 bg-surface px-3 py-2 text-xs text-fg-muted">
                            正在渲染交互界面…
                          </div>
                        }
                      >
                        <LazyGenerativeUI
                          code={segment.code}
                          streaming={segment.streaming && isStreamingMsg}
                          conversationId={conversationId}
                          messageKey={`${m.id || `i${index}`}-${si}`}
                          onAction={onGenUIAction}
                        />
                      </Suspense>
                    ),
                  )}
                </div>
              ) : (
                <div className="chat-md">
                  {isStreamingMsg ? (
                    /* 流式进行中：纯文本渲染（跳过 Markdown 解析/语法高亮），完成后切回 Markdown */
                    <span className="whitespace-pre-wrap">
                      {stripToolCmds(stripEmotionTag(textOnly(m.content)))}
                      <span className="stream-caret" aria-hidden="true" />
                    </span>
                  ) : (
                    <MarkdownContent content={textOnly(m.content)} fallback="" />
                  )}
                </div>
              )}
            </CollapsibleBody>
          )
        ) : (
          <>
            {m.attachments && m.attachments.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                {m.attachments.map((a) => (
                  <span
                    key={a.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300"
                    title={a.content.slice(0, 200)}
                  >
                    <svg
                      className="h-3.5 w-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25"
                      />
                    </svg>
                    <span className="truncate">{a.title}</span>
                  </span>
                ))}
              </div>
            )}
            <span className="whitespace-pre-wrap">{m.content}</span>
          </>
        )}
        {/* 结构化选项：点击即发送对应字母，复用统一解析链路，不额外伪造消息 */}
        {m.role === "assistant" &&
          !isStreamingMsg &&
          !m.error &&
          choiceOptions &&
          choiceOptions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {choiceOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onChooseOption?.(option.id)}
                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-fg-muted transition duration-[var(--dur-quick)] hover:border-accent/50 hover:text-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="font-semibold">{option.id}</span>
                  <span className="max-w-[24ch] truncate">{option.label}</span>
                </button>
              ))}
            </div>
          )}

        {/* 最简来源行：只留域名链接，不加卡片边框/网格 */}
        {m.role === "assistant" &&
          !isStreamingMsg &&
          sourceLinks.length >= 2 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-line/70 pt-1.5 text-xs leading-4 text-fg-faint">
              <span className="text-fg-muted">参考</span>
              {sourceLinks.map((l) => (
                <a
                  key={l.url}
                  href={l.url}
                  target="_blank"
                  rel="noreferrer"
                  title={l.title}
                  className="max-w-[42%] truncate underline-offset-2 transition hover:text-accent hover:underline"
                >
                  {l.host || l.title}
                </a>
              ))}
            </div>
          )}

        {/* 学习卡片：课件 / 练习 / 复习 / 路线（内容实时读学习库） */}
        {m.role === "assistant" && m.studyCards && m.studyCards.length > 0 && (
          <div>
            {m.studyCards.map((c, ci) => (
              <StudyChatCard
                key={`${c.kind}-${c.subjectId || ""}-${c.nodeId || ""}-${ci}`}
                card={c}
                busy={busy}
                sessionId={sessionId}
                onAsk={onStudyAsk}
                onOpen={onOpenStudy}
              />
            ))}
          </div>
        )}

        {/* 生成失败：结构化错误块（一句事实 + 可执行动作），不再上屏接口原文 */}
        {m.role === "assistant" && m.error && (
          <div
            role="alert"
            className="flex flex-wrap items-start gap-2 rounded-control border border-danger/25 bg-danger/[0.06] px-3 py-2"
          >
            <svg
              className="mt-[3px] h-3.5 w-3.5 shrink-0 text-danger"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v5M12 16h.01" />
            </svg>
            <div className="min-w-0 flex-1">
              <p className="text-sub leading-relaxed text-fg">{m.content}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-fg-faint">
                {m.errorKind === "auth"
                  ? "到设置里重新填写 Key，或改用其他模型服务商"
                  : m.errorKind === "network"
                    ? "检查网络或代理后重试"
                    : "可以稍后重试，或检查设置里的模型配置"}
              </p>
            </div>
            <div className="flex w-full justify-end gap-1.5 sm:w-auto">
              {m.errorKind === "auth" && onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex h-7 cursor-pointer items-center rounded-control border border-border-control bg-surface px-2.5 text-xs font-medium text-fg transition-colors duration-[var(--dur-quick)] hover:bg-sunken"
                >
                  打开设置
                </button>
              )}
              <button
                type="button"
                onClick={() => onRetry?.(index)}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-control bg-brand px-2.5 text-xs font-medium text-on-brand transition-[opacity,transform] duration-[var(--dur-quick)] hover:opacity-90 active:scale-[0.98]"
              >
                <svg
                  className="h-3 w-3"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M16.023 9.348h4.992V4.356m-1.468 10.575a7.5 7.5 0 11-2.02-5.152"
                  />
                </svg>
                重试
              </button>
            </div>
          </div>
        )}

        {m.role === "assistant" && (
          <div
            className={`mt-1 flex items-center gap-1 opacity-0 transition group-hover:opacity-100 max-sm:opacity-100`}
          >
            <button
              onClick={() => {
                navigator.clipboard.writeText(m.content).catch(() => {});
              }}
              className="rounded-md p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-300"
              title="复制回复"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            </button>
            <button
              onClick={() => {
                const urls = m.content.match(
                  /https?:\/\/[^\s<>"{}|\\^`\[\]]+/g,
                );
                onOpenAgent(urls?.[0]);
              }}
              className="rounded-md p-1 text-gray-400 transition hover:text-blue-600 dark:hover:text-blue-400"
              title="在 Agent 中打开"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21"
                />
              </svg>
            </button>
            {/* 满意度反馈 */}
            <span className="mx-0.5 h-4 w-px bg-gray-200 dark:bg-gray-700" />
            <button
              onClick={() => onFeedback(index, 1)}
              className={`rounded-md p-1 transition ${
                feedbackRating === 1
                  ? "text-gray-700 dark:text-gray-300"
                  : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              }`}
              title="满意"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3H14zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3" />
              </svg>
            </button>
            <button
              onClick={() => onFeedback(index, -1)}
              className={`rounded-md p-1 transition ${
                feedbackRating === -1
                  ? "text-gray-700 dark:text-gray-300"
                  : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              }`}
              title="不满意"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M10 15v4a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3H10zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

/** 导航栏角色头像：懒加载 + 加载完成淡入（优化模型图片加载）；未设置头像时不渲染任何占位 */
function BotAvatar({
  src,
  className = "h-5 w-5",
}: {
  src?: string;
  name?: string;
  className?: string;
  textCls?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  // 默认不展示头像（用户要求）：没有图片时不渲染任何占位
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onLoad={() => setLoaded(true)}
      className={`shrink-0 rounded-full object-cover transition-opacity duration-[var(--dur-base)] ${loaded ? "opacity-100" : "opacity-0"} ${className}`}
    />
  );
}

/**
 * 空态快捷建议：基于现有功能（Live2D / 知识库操作 / 站点文档）的紧凑提示，点击直接发送给 AI 回复。
 */
const EMPTY_PROMPTS = [
  "介绍一下你的 Live2D 角色",
  "看看我的知识库里有什么",
  "介绍一下这个站点的使用文档",
];

function EmptyStateFeatures({
  className = "",
  onPick,
}: {
  className?: string;
  onPick: (text: string) => void;
}) {
  return (
    <div className={"flex w-full flex-wrap justify-center gap-2.5 " + className}>
      {EMPTY_PROMPTS.map((s) => (
        <button
          key={s}
          onClick={() => onPick(s)}
          className="group flex cursor-pointer items-center gap-2 rounded-pill border border-line bg-surface px-4 py-2.5 text-sub text-fg-muted shadow-soft transition duration-[var(--dur-quick)] ease-out hover:-translate-y-px hover:border-line-strong hover:text-fg active:translate-y-0 active:scale-[0.99]"
        >
          <span>{s}</span>
          <svg
            className="h-3 w-3 shrink-0 text-fg-faint transition-transform duration-[var(--dur-quick)] group-hover:translate-x-0.5 group-hover:text-accent"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      ))}
    </div>
  );
}

/**
 * 极简搜索/生成状态行：不加卡片、不加阶段条、不加骸架屏，只留一行。
 * 执行中显示当前动作；完成后由结果入口/来源行接管。
 */
const SearchStatusLine = memo(function SearchStatusLine({
  isSearch,
  activity,
  count,
}: {
  isSearch: boolean;
  activity?: ActivityItem;
  count?: number;
}) {
  return (
    <div className="flex items-center gap-1.5 py-1.5 text-xs leading-4 text-fg-muted sm:pl-11">
      <svg
        className="h-3 w-3 shrink-0 animate-spin"
        viewBox="0 0 24 24"
        fill="none"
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
          d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
        />
      </svg>
      <span className="shrink-0">{isSearch ? "搜索中…" : "生成中…"}</span>
      {activity?.label && (
        <>
          <span className="text-gray-300 dark:text-gray-600">·</span>
          <span className="min-w-0 truncate">
            {activity.label}
            {activity.detail ? ` ${activity.detail}` : ""}
          </span>
        </>
      )}
      {!!count && count > 0 && (
        <>
          <span className="text-gray-300 dark:text-gray-600">·</span>
          <span className="shrink-0">{count} 条</span>
        </>
      )}
    </div>
  );
});

export interface BotItem {
  id: number;
  name: string;
  config: AIChatConfig;
  page: Page;
}

interface AIChatProps {
  config: AIChatConfig;
  pageId: number;
  center?: boolean;
  bots?: BotItem[];
  onSwitchBot?: (id: number) => void;
  canManage?: boolean;
  onManage?: () => void;
  enableArticles?: boolean;
  enableCustomApi?: boolean;
}

const STORAGE_PREFIX = "kimo_chat_";

/** 截断长文本到上限（末尾省略号），避免知识库/浏览文章/网络结果等上下文过度消耗 token */
function clamp(text: string, max: number): string {
  if (!text || text.length <= max) return text;
  return text.slice(0, max) + "…";
}

/** Agent 面板状态（打开/tab/地址/编辑内容）持久化 key */
const AGENT_STATE_KEY = (pageId: number) => `kimo_ai_agent_state_${pageId}`;
/** 各会话最近生成的 View 文章话题持久化 key */
const VIEW_TOPIC_KEY = (pageId: number) => `kimo_ai_viewtopic_${pageId}`;
/** 各会话最近生成的 View 文章简介持久化 key（AI 记忆用，避免每次对话重读整篇文章） */
const VIEW_INTRO_KEY = (pageId: number) => `kimo_view_intro_${pageId}`;

/** 判断用户消息是否与当前 View 文章相关（决定是否注入整篇全文 —— token 优化） */
function viewArticleRelevant(userMsg: string, topic: string): boolean {
  const t = userMsg || "";
  if (
    /文章|总结|优化|修改|精简|改|上文|这篇|那篇|内容|继续|展开|详细|推荐|介绍|讲讲|说说|作品|资料|补充|哪几部|列表|清单|整理/.test(
      t,
    )
  )
    return true;
  // 话题任意 ≥2 字片段命中（跳过通用词，避免误判）：如话题「2026年7月新番」→ 用户说「新番」命中
  const tk = (topic || "").replace(/[，。、；：""''（）()·\-—\s]+/g, "");
  const stop = new Set([
    "今天",
    "昨天",
    "最新",
    "今年",
    "什么",
    "怎么",
    "还有",
    "那个",
    "这个",
    "关于",
    "一个",
    "一下",
    "2026",
    "2025",
    "推荐",
    "介绍",
  ]);
  for (let i = 0; i + 2 <= tk.length; i++) {
    const seg = tk.slice(i, i + 2);
    if (stop.has(seg) || /^[\d]+$/.test(seg)) continue;
    if (t.includes(seg)) return true;
  }
  return false;
}

/**
 * View 文章生成完整后，AI 以「角色人格」提炼一段简短介绍（供聊天展示 + 记忆注入）。
 * persona 传角色人格（role 档案 buildLorePrompt 或系统提示词），让简介像角色本人说话，
 * 而非千篇一律的"已为你整理好…"。失败返回空串（不阻塞浏览流程）。
 */
async function deriveViewIntro(
  cfg: AIChatConfig,
  topic: string,
  article: string,
  persona: string,
): Promise<string> {
  try {
    const body = () =>
      JSON.stringify({
        model: cfg.model,
        messages: [
          {
            role: "system",
            content:
              (persona ? persona + "\n\n" : "") +
              "今天是 " +
              todayStr() +
              "。你刚帮用户查到了关于「" +
              topic +
              "」的资料（综合研究文章，含多语言来源资料）。请以**你自己的性格与语气**（平时怎么跟用户聊天就怎么说），用 1-3 句简短自然地向用户介绍查到的核心内容与亮点（涉及具体数据/日期/来源站名时保留并注明）。要求：像角色本人说话，有辨识度；不要输出 Markdown 标题；不要出现「已为你整理好/简介如下/文章生成/完整文章请看面板」这类说明性套话；不要用 📋 等 emoji 前缀；不要附 [表情:] 或任何工具指令。",
          },
          { role: "user", content: clamp(article, 3000) },
        ],
        temperature: 0.7,
        // 推理模型会先消耗 reasoning token，按模型调大避免 content 为空
        max_tokens: resolveMaxTokens(cfg.model, 400),
        stream: false,
      });
    const fetchOnce = async () => {
      const res = await fetch(
        cfg.endpoint.replace(/\/+$/, "") + "/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: body(),
        },
      );
      if (!res.ok) return "";
      const j = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return String(j?.choices?.[0]?.message?.content || "").trim();
    };
    let raw = await fetchOnce();
    if (!raw) raw = await fetchOnce();
    return stripToolCmds(raw).replace(/\s+/g, " ").slice(0, 300);
  } catch {
    return "";
  }
}

async function streamChat(
  cfg: AIChatConfig,
  msgs: Message[],
  onUpdate: (content: string) => void,
  signal: AbortSignal,
  summary = "",
  knowledge = "",
  memory = "",
  web = "",
  webTools = true,
  browseMode = false,
  viewArticle = "",
  viewIntro = "",
  personaKnowledge = "",
  autoMode = false,
  fastMode = false,
  lorePrompt = "",
  pureRole = false,
  l2dEnabled = false,
  ttsMode = false,
  siteDoc = "",
  knowledgeFusion = false,
  notion = "",
  notionIntent = false,
  turnNote = "",
  /** 思考过程回调：只用于展示层（不写入消息内容） */
  onReasoning?: (text: string) => void,
  /** 当前会话绑定的角色（显式注入，避免只依赖界面显示名称） */
  character?: { id: string; name: string; version: string },
  /** Live2D 面对面模式：注入自然短句表达策略（完整回复仍会写入历史） */
  live2dChat = false,
) {
  // skill 模块化：按轮次上下文与开关「just-in-time」组装 system 提示词。
  // 每个功能一个独立 skill 段（搜索/知识库/View/人格/记忆/Live2D），只注入相关段，
  // 减少「多 skill 拼一条」造成的混乱与 token 浪费（参考 Anthropic context engineering）。
  // 上下文段各自 clamp（可压缩段），指令段不 clamp（保留段）；Live2D 段仅开启时注入。
  const sys = assembleSystem({
    knowledge,
    memory,
    personaKnowledge,
    summary,
    web,
    viewArticle,
    viewIntro,
    siteDoc,
    knowledgeFusion,
    notion,
    notionIntent,
    lorePrompt,
    systemPrompt: cfg.systemPrompt,
    pureRole,
    webTools,
    browseMode,
    autoMode,
    fastMode,
    l2dEnabled,
    ttsMode,
    live2dChat,
    characterId: character?.id,
    characterName: character?.name,
    characterVersion: character?.version,
  });
  const t0 = performance.now();
  // 交互状态（如「用户选择了 D」）属于本轮系统级事实，追加在主 system 之后，
  // 不伪造用户消息、不写入消息历史，避免展示层出现额外内容。
  const finalSys = turnNote ? `${sys}\n\n${turnNote}` : sys;
  const res = await fetch(
    cfg.endpoint.replace(/\/+$/, "") + "/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: finalSys },
          ...msgs.map((m) => ({ role: m.role, content: m.content })),
        ],
        temperature: 0.7,
        stream: true,
        // 按模型适配输出上限：推理模型（reasoner/thinking）思考先占 token 必须给足；
        // Kimi moonshot-v1 默认仅 1024，长文/文章生成易被截断，自动调大
        max_tokens: resolveMaxTokens(cfg.model),
      }),
      signal,
    },
  );
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(
      `AI 请求失败 (${res.status})${t ? ": " + t.slice(0, 100) : ""}`,
    );
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("不支持流式");
  const dec = new TextDecoder();
  let full = "";
  // 推理模型（reasoner/thinking）思考在 delta.reasoning_content 或 <|thinking|> 内，
  // 本地累计仅用于从正文剥离，不展示、不入消息
  let reasoning = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const line of dec
      .decode(value, { stream: true })
      .split("\n")
      .filter((l) => l.startsWith("data: "))) {
      const d = line.slice(6);
      if (d === "[DONE]") continue;
      try {
        const j = JSON.parse(d);
        const { content: t, reasoning: rt } = parseDelta(j.choices?.[0]?.delta);
        // 兼容部分服务端把思考直接放 content（无 reasoning_content）的模型：
        // 形如 <|thinking|>...<|/thinking|> 时剥离，仅保留正文
        if (rt) {
          reasoning += rt;
          onReasoning?.(reasoning);
        } else if (t) {
          const isReasoningStream =
            cfg.model.toLowerCase().includes("reasoner") ||
            cfg.model.toLowerCase().includes("thinking");
          if (isReasoningStream && t.includes("<|thinking|>")) {
            let rest = t;
            while (rest.includes("<|thinking|>")) {
              const i0 = rest.indexOf("<|thinking|>");
              const i1 = rest.indexOf("<|/thinking|>");
              if (i1 > i0) {
                full += rest.slice(0, i0);
                reasoning += rest.slice(i0 + "<|thinking|>".length, i1);
                rest = rest.slice(i1 + "<|/thinking|>".length);
              } else {
                // 未闭合：当前块之后的剩余都视为思考（下次 chunk 拼接）
                full += rest.slice(0, i0);
                reasoning += rest.slice(i0 + "<|thinking|>".length);
                rest = "";
              }
            }
            full += rest;
            onUpdate(full);
            onReasoning?.(reasoning);
          } else {
            full += t;
            onUpdate(full);
          }
        }
      } catch {}
    }
  }
  // 埋点：记录 system 字符数（≈token）与耗时，供优化前后对比（不影响功能）
  trackAICall({
    task: "chat",
    model: cfg.model,
    sysChars: sys.length,
    ms: Math.round(performance.now() - t0),
    ts: Date.now(),
  });
  return { content: full };
}

/** TTS 朗读文本 */
const SESSION_STORAGE = (pageId: number) =>
  STORAGE_PREFIX + "sessions_" + pageId;
/** 当前主对话会话：刷新后继续上次打开的会话 */
const ACTIVE_SESSION_STORAGE = (pageId: number) =>
  STORAGE_PREFIX + "active_session_" + pageId;

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** 会话列表时间：今天显示时:分，昨天显示「昨天」，同年显示月/日，跨年显示年月日 */
function formatSessionTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(
      d.getMinutes(),
    ).padStart(2, "0")}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "昨天";
  if (d.getFullYear() === now.getFullYear())
    return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 用 AI 从对话上下文提炼 1 个搜索关键词（避免把闲聊/追问当关键词），失败返回空串 */
async function deriveSearchKeyword(
  cfg: AIChatConfig,
  msgs: Message[],
): Promise<string> {
  try {
    const t0 = performance.now();
    const convo = msgs
      .slice(-5)
      .map(
        (m) =>
          `${m.role === "user" ? "用户" : "AI"}：${m.content
            .replace(/\[[\s\S]*?\]/g, "")
            .slice(0, 200)}`,
      )
      .join("\n");
    if (!convo.trim()) return "";
    const sys =
      "你是搜索关键词提取器。今天是 " +
      todayStr() +
      "。根据下面这段对话，提炼 1 个最合适的网络搜索关键词，**必须多语言混合**：保留用户原语言关键词 + 空格 + 英文翻译（整体 5-40 字，可直接用于搜索引擎）；若话题涉及日本动漫/新番/日文资料，再附日文关键词；涉及韩国内容附韩文。示例：中文「2026年7月新番」→「2026年7月新番 anime summer 2026 夏アニメ」；日文「2026年夏アニメ」→「2026年夏アニメ 一覧 anime summer 2026 2026年7月新番」；英文「summer anime lineup」→「2026 summer anime lineup 2026年7月新番 夏アニメ」。这样中英日多语源都能命中；若涉及近期/最新事件，关键词里带上日期如 2026年8月。只输出关键词本身，不要引号、不要解释、不要换行。";
    const body = () =>
      JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: convo },
        ],
        temperature: 0.3,
        // 推理模型会先消耗 reasoning token，按模型调大避免 content 为空
        max_tokens: resolveMaxTokens(cfg.model, 800),
        stream: false,
      });
    // 推理模型会先消耗 reasoning token，max_tokens 给足 + 空内容重试一次
    const fetchOnce = async () => {
      const res = await fetch(
        cfg.endpoint.replace(/\/+$/, "") + "/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: body(),
        },
      );
      if (!res.ok) return "";
      const j = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return String(j?.choices?.[0]?.message?.content || "").trim();
    };
    let raw = await fetchOnce();
    if (!raw) raw = await fetchOnce();
    const kw = raw.replace(/["'“”]/g, "").replace(/\n+/g, " ");
    trackAICall({
      task: "deriveKeyword",
      model: cfg.model,
      sysChars: sys.length,
      ms: Math.round(performance.now() - t0),
      ts: Date.now(),
    });
    return kw.slice(0, 40);
  } catch {
    return "";
  }
}

/**
 * auto-knowledge：对话完成后在后台提炼「人格笔记」+ 值得联网补充的话题关键词。
 * 返回 { note, keyword }；失败返回空。
 */
async function derivePersonaKnowledge(
  cfg: AIChatConfig,
  msgs: Message[],
  currentKnowledge: string,
): Promise<{ note: string; keyword: string }> {
  try {
    const t0 = performance.now();
    const convo = msgs
      .slice(-6)
      .map(
        (m) =>
          `${m.role === "user" ? "用户" : "AI"}：${m.content
            .replace(/\[[\s\S]*?\]/g, "")
            .slice(0, 180)}`,
      )
      .join("\n");
    const sys =
      "你是「人格学习引擎」。阅读这段对话，提炼 1 条能让你更贴合自己人设、更懂用户的简短笔记（≤60 字，写人格洞察/用户偏好/相处之道），并给出 1 个值得联网补充了解的话题关键词（若有，否则写“无”）。严格按两行输出：\n笔记：...\n关键词：... 或 无";
    const userMsg = `已有笔记：\n${currentKnowledge || "（无）"}\n\n本次对话：\n${convo}`;
    const body = () =>
      JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: userMsg },
        ],
        temperature: 0.5,
        // 推理模型会先消耗 reasoning token，按模型调大避免 content 为空
        max_tokens: resolveMaxTokens(cfg.model, 1200),
        stream: false,
      });
    // 推理模型会先消耗 reasoning token，max_tokens 给足 + 空内容重试一次
    const fetchOnce = async () => {
      const res = await fetch(
        cfg.endpoint.replace(/\/+$/, "") + "/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: body(),
        },
      );
      if (!res.ok) return "";
      const j = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return String(j?.choices?.[0]?.message?.content || "").trim();
    };
    let raw = await fetchOnce();
    if (!raw) raw = await fetchOnce();
    // 解析：优先 "笔记：" 前缀；取不到时把整段第一行当笔记，避免格式漂移丢数据
    const lines = raw
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    let note = "";
    let keyword = "";
    for (const l of lines) {
      if (!note && /^笔记[:：]/.test(l)) note = l.replace(/^笔记[:：]\s*/, "");
      else if (/^关键词[:：]/.test(l))
        keyword = l.replace(/^关键词[:：]\s*/, "");
    }
    if (!note && lines.length) {
      const first = lines[0].replace(/^笔记[:：]\s*/, "");
      if (!/^关键词[:：]/.test(first)) note = first;
    }
    if (!keyword) {
      const k = lines.find((l) => l.startsWith("关键词"));
      if (k) keyword = k.replace(/^关键词[:：]\s*/, "");
    }
    note = note
      .replace(/["'“”]/g, "")
      .replace(/\n+/g, " ")
      .slice(0, 80);
    const kwRaw = keyword
      .replace(/["'“”]/g, "")
      .replace(/\n+/g, " ")
      .trim();
    const kw = kwRaw && kwRaw !== "无" ? kwRaw.slice(0, 40) : "";
    trackAICall({
      task: "personaNote",
      model: cfg.model,
      sysChars: sys.length,
      ms: Math.round(performance.now() - t0),
      ts: Date.now(),
    });
    return { note, keyword: kw };
  } catch {
    return { note: "", keyword: "" };
  }
}

/**
 * Live2D 角色设定：根据（可空的）网络资料 + AI 既有知识，生成「人物世界观·人格档案」。
 * 只输出 JSON（world/personality/tone/background/likes/relations/notes），失败返回 null。
 */
/**
 * Live2D 角色设定：分项生成「人物世界观·人格档案」。
 * 为避免一次生成敷衍，按维度分开调用 AI：①世界观与性格 ②人物资料（背景/喜好） ③朋友与重要关系 ④资料要点。
 * 每维度独立 JSON 输出、独立容错（失败返回空字段），合并后整体校验。
 */
async function deriveLive2dLore(
  cfg: AIChatConfig,
  name: string,
  webText: string,
): Promise<Live2dLoreDraft | null> {
  const slice = (s: string, n = 320) => (s || "").trim().slice(0, n);
  const baseUser = webText
    ? `角色：${name}\n\n===== 网络资料 =====\n${clamp(webText, 6000)}\n===== 资料结束 =====`
    : `角色：${name}\n\n（未搜索到网络资料，请基于你的既有认知整理。）`;

  /** 单次分项调用：返回 JSON 字段，失败返回 null（内部重试一次） */
  const gen = async (
    system: string,
  ): Promise<Record<string, string> | null> => {
    const body = () =>
      JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: baseUser },
        ],
        temperature: 0.6,
        // 推理模型会先消耗 reasoning token，按模型调大避免 content 为空
        max_tokens: resolveMaxTokens(cfg.model, 1200),
        stream: false,
      });
    const fetchOnce = async () => {
      const res = await fetch(
        cfg.endpoint.replace(/\/+$/, "") + "/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: body(),
        },
      );
      if (!res.ok) return "";
      const j = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return String(j?.choices?.[0]?.message?.content || "").trim();
    };
    let raw = await fetchOnce();
    if (!raw) raw = await fetchOnce();
    // 容错：剥掉 ```json ... ``` 包裹（AI 偶尔会包一层代码块）
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const j = JSON.parse(raw.slice(start, end + 1)) as Record<
        string,
        unknown
      >;
      const out: Record<string, string> = {};
      for (const k of Object.keys(j)) out[k] = String(j[k] ?? "").trim();
      return out;
    } catch {
      return null;
    }
  };

  // 分项并行生成（分开生成更完整，避免一次生成敷衍）
  const head =
    "你是角色资料整理引擎。请深度思考，结合网络资料（可能为空则依赖你对这个角色的既有认知）、官方设定与剧情细节，从多角度深入挖掘，专注整理角色的【";
  const tail =
    "】。只输出一个 JSON 对象（不要多余文字、不要 markdown 代码块），中文，客观克制，不要露骨或编造明显违背作品设定的内容。";
  const [core, profile, rels, notesGen] = await Promise.all([
    gen(
      head +
        "世界观与性格" +
        tail +
        " 字段：world（世界观，角色所在作品/世界的背景，40-180 字）、personality（性格，40-180 字）、tone（语气/说话风格，20-120 字）",
    ),
    gen(
      head +
        "人物资料" +
        tail +
        " 字段：background（背景故事/经历，40-200 字）、likes（喜好与擅长，40-160 字）",
    ),
    gen(
      head +
        "朋友与重要关系" +
        tail +
        " 字段：relations（重要关系/同伴/家人，列出具体名字与关系，越具体越好，40-220 字）",
    ),
    gen(
      head +
        "资料要点" +
        tail +
        " 字段：notes（把网络资料中的关键事实浓缩成 2-4 条，各条用分号分隔；若无资料写空字符串）",
    ),
  ]);

  const draft: Live2dLoreDraft = {
    world: slice(core?.world ?? ""),
    personality: slice(core?.personality ?? ""),
    tone: slice(core?.tone ?? ""),
    background: slice(profile?.background ?? ""),
    likes: slice(profile?.likes ?? ""),
    relations: slice(rels?.relations ?? ""),
    notes: slice(notesGen?.notes ?? "", 500),
  };
  if (
    !draft.world &&
    !draft.personality &&
    !draft.background &&
    !draft.relations
  )
    return null;
  return draft;
}

export function AIChat({
  config,
  pageId,
  center,
  bots,
  onSwitchBot,
  canManage,
  onManage,
  enableCustomApi,
}: AIChatProps) {
  const { settings } = useSite();
  const { toast } = useToast();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  // 站点标签/图标：AI Chat 页面用当前 AI 机器人的名称与头像（Layout/SiteProvider 在 /ai 路径已跳过站点标题设置，避免覆盖）
  useEffect(() => {
    document.title = config.botName || "AI";
  }, [config.botName]);
  const [sessions, setSessions] = useState<Session[]>(() => {
    try {
      const r = localStorage.getItem(SESSION_STORAGE(pageId));
      if (r) {
        const p = JSON.parse(r);
        if (Array.isArray(p) && p.length) {
          // 学习卡片只保留已经落地的（生成中/失败是临时态，刷新后不再展示）
          return (p as Session[]).map((s) => ({
            ...s,
            messages: Array.isArray(s.messages)
              ? s.messages.map((m) =>
                  m.studyCards
                    ? { ...m, studyCards: reviveStudyCards(m.studyCards) }
                    : m,
                )
              : [],
          }));
        }
      }
    } catch {}
    return [
      { id: uid(), title: "新对话", messages: [], createdAt: Date.now() },
    ];
  });
  const [activeId, setActiveId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_SESSION_STORAGE(pageId));
      if (saved && sessions.some((s) => s.id === saved)) return saved;
    } catch {}
    return sessions[0]?.id || "";
  });
  const [input, setInput] = useState("");
  /** 会话草稿：切换会话时各自保留输入内容，避免把 A 会话的草稿带进 B 会话 */
  const sessionDraftsRef = useRef<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  // 刷新后继续上次打开的主对话会话（会话被删除时上面的校验会回落到最新会话）
  useEffect(() => {
    if (!activeId) return;
    try {
      localStorage.setItem(ACTIVE_SESSION_STORAGE(pageId), activeId);
    } catch {}
  }, [activeId, pageId]);
  /**
   * 流式进行中标记：用于「流式期间最后一条消息走轻量纯文本渲染，完成后切回 Markdown」，
   * 避免每条 stream chunk 触发 ReactMarkdown 解析 + 语法高亮拖垮低端设备。
   */
  const [streaming, setStreaming] = useState(false);
  /** 流式生命周期：开启时标记 streaming（最后一条走纯文本渲染）并在低性能设备上暂挂 Live2D 渲染，
   *  结束/失败/中止时恢复，避免生成期间 Live2D 与 React 重渲染在主线程抢资源 */
  const beginStreaming = useCallback(() => {
    setStreaming(true);
    if (isLowPerfDevice()) setLive2dBusy(true);
  }, []);
  const endStreaming = useCallback(() => {
    setStreaming(false);
    if (isLowPerfDevice()) setLive2dBusy(false);
  }, []);
  const [cooldown, setCooldown] = useState(() => {
    try {
      const end = Number(
        localStorage.getItem(STORAGE_PREFIX + "cooldown_" + pageId),
      );
      if (end > Date.now()) return Math.ceil((end - Date.now()) / 1000);
    } catch {}
    return 0;
  });
  const [speakingIdx, setSpeakingIdx] = useState(-1);
  /**
   * 角色交互状态层（纯逻辑）：由真实事件推进——用户发送、piRunner 生命周期回调、
   * 工具开始/结束、流式 token、TTS 播放。胶囊只订阅快照，不做关键词/定时推断。
   * 放在组件内保证多会话实例互不串状态。
   */
  const interaction = useMemo(() => {
    const machine = createCharacterInteractionMachine();
    return {
      machine,
      source: createCharacterAgentInteractionSource({ machine }),
    };
  }, []);
  /** 手机沉浸：胶囊订阅状态机快照（桌面不渲染胶囊，值不参与桌面任何布局） */
  const [interactionSnapshot, setInteractionSnapshot] = useState(() =>
    interaction.machine.getSnapshot(),
  );
  useEffect(
    () => interaction.machine.subscribe((snap) => setInteractionSnapshot(snap)),
    [interaction],
  );
  /** 朗读播放 token：新朗读/停止会使 in-flight 异步合成作废（防旧的缓存命中后覆盖新朗读） */
  const ttsPlayRef = useRef(0);
  const [stick, setStick] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem("kimo_ai_sidebar_collapsed");
      return saved === null || saved === "1";
    } catch {
      return true;
    }
  });
  /** 侧边栏会话拖拽排序：拖拽中的卡片索引 + 悬停目标索引（用于插入指示） */
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [localCfg, setLocalCfg] = useState(() => getLocalCfg(pageId));
  /** 原生工具调用（pi-agent-core Agent 模式）：默认开启，不支持 tools 时自动回退 */
  const [agentNativeTools] = useState(() => loadAgentNativeTools());
  const [apiModalOpen, setApiModalOpen] = useState(false);
  /** 主区域视图：chat=对话；workspace=统一工作区；kb/study/settings 为兼容旧入口的全屏页 */
  const [mainView, setMainView] = useState<
    "chat" | "workspace" | "kb" | "settings" | "study"
  >("chat");
  /** 学习库当前聚焦的科目（从对话卡片点「学习库」进入时定位） */
  const [studyFocusId, setStudyFocusId] = useState<string | undefined>();
  /** 顶栏高度（全屏页从顶栏下方开始，不遮挡顶栏） */
  const [headerH, setHeaderH] = useState(56);
  const headerRef = useRef<HTMLDivElement>(null);
  /** 会话搜索：常驻顶部搜索框，按标题过滤 */
  const [wsQuery, setWsQuery] = useState("");
  /** 触摸长按（移动端会话管理入口）：500ms 后打开上下文菜单 */
  const longPressRef = useRef<{
    timer: number;
    fired: boolean;
    x: number;
    y: number;
  } | null>(null);
  /** 长按打开菜单后抑制随后的 click，避免误切换会话 */
  const suppressSessionClickRef = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
    },
    [],
  );
  /** 会话「更多操作」菜单：行尾 ⋯ 触发，重命名/删除统一收进菜单 */
  const [sessionMenu, setSessionMenu] = useState<{
    id: string;
    left: number;
    top: number;
  } | null>(null);
  /** 菜单关闭后把焦点还给触发按钮（键盘可达） */
  const sessionMenuTriggerRef = useRef<HTMLElement | null>(null);
  /** 删除会话前的确认（复用 ConfirmDialog） */
  const [confirmSession, setConfirmSession] = useState<Session | null>(null);
  const [articleOpen, setArticleOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(() => {
    try {
      const s = JSON.parse(
        localStorage.getItem(AGENT_STATE_KEY(pageId)) || "{}",
      );
      return s.open === true;
    } catch {}
    return false;
  });
  /** 移动端「工具箱」入口小提示（浏览/知识库/编辑器），首次显示几秒后消失 */
  const [agentHint, setAgentHint] = useState(false);
  useEffect(() => {
    // 桌面端不需要提示；仅移动端且尚未提示过时显示
    const shown = localStorage.getItem("kimo_agent_hint_shown") === "1";
    if (window.innerWidth < 1024 && !shown && !agentOpen) {
      setAgentHint(true);
      const t = setTimeout(() => {
        setAgentHint(false);
        try {
          localStorage.setItem("kimo_agent_hint_shown", "1");
        } catch {}
      }, 4000);
      return () => clearTimeout(t);
    }
  }, [agentOpen]);
  const [kbPickerOpen, setKbPickerOpen] = useState(false);
  const [chatPrefsOpen, setChatPrefsOpen] = useState(false);
  const [kbAttachments, setKbAttachments] = useState<
    { id: string; title: string; content: string }[]
  >([]);
  /** 选中态直接由待发送附件派生：取消选择会移除附件，输入区附件标签删除也会同步到面板 */
  const kbSelectedIds = useMemo(
    () => kbAttachments.map((attachment) => attachment.id),
    [kbAttachments],
  );
  const onKbPickerToggle = useCallback(
    (note: { id: string; title: string; content: string }) => {
      setKbAttachments((prev) =>
        prev.some((attachment) => attachment.id === note.id)
          ? prev.filter((attachment) => attachment.id !== note.id)
          : [
              ...prev,
              { id: note.id, title: note.title, content: note.content },
            ],
      );
    },
    [],
  );
  // Live2D 化身：默认开启（「/」弹窗可关），AI 根据对话情境控制表情
  const [live2dOn, setLive2dOn] = useState(() => {
    try {
      return localStorage.getItem("kimo_live2d_on") !== "0";
    } catch {
      return true;
    }
  });
  /** Live2D 功能是否生效（用户开关 + 后台开关） */
  const l2dEnabled = live2dOn && settings.live2d_enable !== "0";
  /** 统一学习会话：聊天紧凑卡 / 专注层 / Live2D 对话框共享 */
  const learning = useLearningState(activeId);
  // 背诵状态按会话隔离：切换会话立即读取该会话自己的进度（旧会话完整保留）
  useEffect(() => {
    setLearningConversation(activeId);
    // 旧版全局会话只接管给当前会话一次，之后不再跨会话泄漏
    adoptLegacyLearning(activeId);
  }, [activeId]);
  // 学习事件 → 角色动作（只初始化一次；动画失败不影响复习）
  useEffect(() => {
    initLearningLive2dBridge();
  }, []);
  /** 手机布局检测（沉浸 Live2D 模式仅手机） */
  const [isMobile, setIsMobile] = useState(() =>
    typeof window === "undefined" ? false : window.innerWidth < 1024,
  );
  useEffect(() => {
    const onR = () => setIsMobile(window.innerWidth < 1024);
    window.addEventListener("resize", onR);
    return () => window.removeEventListener("resize", onR);
  }, []);
  /**
   * 手机断点（≤768px）：恢复旧版沉浸式 Live2D 舞台。
   * 桌面（>768px）保持当前紧凑角色卡片 + 常规消息列表，不受影响。
   */
  const [isMobileLive2D, setIsMobileLive2D] = useState(() =>
    typeof window === "undefined" ? false : window.innerWidth <= 768,
  );
  useEffect(() => {
    const onR = () => setIsMobileLive2D(window.innerWidth <= 768);
    window.addEventListener("resize", onR);
    return () => window.removeEventListener("resize", onR);
  }, []);
  /**
   * 手机沉浸 Live2D：角色铺满对话页作为舞台，消息与输入浮在其前方。
   * 关闭 Live2D / 打开 Agent 面板 / 非手机断点时回到当前布局。
   */
  const live2dImmersive = l2dEnabled && !agentOpen && isMobileLive2D;
  /**
   * 沉浸态「看角色」：收起消息区，把躯干/手部点按区还给角色。
   * 默认仍显示最新消息，用户可一键切换。
   */
  const [immersiveFocus, setImmersiveFocus] = useState(false);
  useEffect(() => {
    if (!live2dImmersive) setImmersiveFocus(false);
  }, [live2dImmersive]);
  /** 手机沉浸：输入框聚焦（键盘弹出）时减少底部安全区留白，避免对话栏下方出现大块空白 */
  const [inputFocused, setInputFocused] = useState(false);
  /**
   * 手机沉浸可视高度：跟随 visualViewport 变化（Android 地址栏 / 软键盘），
   * 让「角色区 + 消息区 + 输入区」整体收缩，输入框始终在可视区域内。
   */
  const [viewportH, setViewportH] = useState<number | null>(null);
  useEffect(() => {
    if (!live2dImmersive) {
      setViewportH(null);
      return;
    }
    const vv = window.visualViewport;
    const update = () => {
      const h = vv?.height ?? window.innerHeight;
      // 仅在软键盘明显压缩可视区时才锁定高度；地址栏收起/展开交给 100dvh，
      // 避免滚动过程中页面高度来回变化造成跳动。
      const keyboardOpen = window.innerHeight - h > 120;
      setViewportH(keyboardOpen && h > 0 ? Math.round(h) : null);
    };
    update();
    vv?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, [live2dImmersive]);
  // 加载失败/无 WebGL 时，错误态提供“仅文字对话”出口，保证对话主路径不被角色阻断
  useEffect(() => {
    const onTextOnly = () => setLive2dOn(false);
    window.addEventListener("kimo:live2d-text-only", onTextOnly);
    return () => window.removeEventListener("kimo:live2d-text-only", onTextOnly);
  }, []);
  const toggleLive2d = useCallback(() => {
    setLive2dOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("kimo_live2d_on", next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);
  /** 应用表情：直接写入 live2dCore（Agent 面板 Live2D 舞台 / 移动端 dock 订阅其状态） */
  const applyL2dEmotion = useCallback((em: Emotion) => {
    applyL2dModelEmotion(em);
  }, []);
  // 业务事件（复习评分等）→ 角色表情：状态由真实操作驱动，前端不随意切动画
  useEffect(() => {
    if (!l2dEnabled) return;
    return subscribeAvatarEvents((e) => {
      if (e === "review-start" || e === "review-hard") {
        applyL2dEmotion("thinking");
      } else if (e === "review-again") {
        applyL2dEmotion("sad");
      } else if (e === "review-good" || e === "review-easy") {
        applyL2dEmotion("happy");
      } else {
        applyL2dEmotion("neutral");
      }
    });
  }, [l2dEnabled, applyL2dEmotion]);
  // 关闭 Live2D 开关时释放渲染资源（PIXI app / WebGL 上下文 / 贴图显存）。
  // 只在 true→false 的切换时触发：挂载时已是关闭态不做任何事（避免误清其他实例）。
  const l2dWasEnabledRef = useRef(l2dEnabled);
  useEffect(() => {
    if (l2dWasEnabledRef.current && !l2dEnabled) {
      try {
        disposeLive2d();
      } catch {
        /* 释放失败不影响业务 */
      }
    }
    l2dWasEnabledRef.current = l2dEnabled;
  }, [l2dEnabled]);

  // Live2D 角色选择持久化：首次进入把默认角色落盘；之后一律沿用已保存角色，
  // 刷新/重渲染/恢复会话都不会重新随机或覆盖用户上次选择。
  useEffect(() => {
    if (!l2dEnabled) return;
    try {
      persistResolvedLive2dModel(settings.live2d_model);
    } catch {
      /* 存储不可用时不阻塞渲染 */
    }
  }, [l2dEnabled, settings.live2d_model]);
  const [agentInitUrl, setAgentInitUrl] = useState<string | undefined>(() => {
    try {
      const s = JSON.parse(
        localStorage.getItem(AGENT_STATE_KEY(pageId)) || "{}",
      );
      return s.url || undefined;
    } catch {}
    return undefined;
  });
  const [agentTab, setAgentTab] = useState<
    "artifacts" | "kb" | "edit" | "settings" | "live2d"
  >(() => {
    try {
      const s = JSON.parse(
        localStorage.getItem(AGENT_STATE_KEY(pageId)) || "{}",
      );
      // 历史持久值 web（旧 View tab）统一映射到产物
      if (s.tab === "web") return "artifacts";
      if (
        s.tab === "artifacts" ||
        s.tab === "kb" ||
        s.tab === "edit" ||
        s.tab === "settings" ||
        s.tab === "live2d"
      )
        return s.tab;
    } catch {}
    return "live2d";
  });
  /** 全屏知识库页内部停留位置：列表或编辑器（AI 写入知识库时直接打开编辑器） */
  const [kbPaneTab, setKbPaneTab] = useState<"kb" | "edit">("kb");
  const [agentEditContent, setAgentEditContent] = useState<string | undefined>(
    () => {
      try {
        const s = JSON.parse(
          localStorage.getItem(AGENT_STATE_KEY(pageId)) || "{}",
        );
        return s.edit || undefined;
      } catch {}
      return undefined;
    },
  );
  /** 本轮累计 token 用量（含服务端提示词缓存命中），供底部 powerline 状态栏展示 */
  const [agentUsage, setAgentUsage] = useState<
    import("../lib/agent/piRunner").TokenUsage | undefined
  >(undefined);
  /** 顶栏高度测量（全屏页定位用） */
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const update = () => setHeaderH(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 侧边栏收起 / 切换页面时，关闭会话操作菜单，避免菜单悬空
  useEffect(() => {
    setSessionMenu(null);
  }, [sidebarOpen, sidebarCollapsed, mainView]);

  /** 当前会话浏览生成的 View 文章话题（用于让 AI 读取文章并支持对话续优化） */
  const [viewTopic, setViewTopic] = useState("");
  // Agent 面板状态持久化：刷新后恢复打开状态 / tab / 地址 / 编辑内容
  useEffect(() => {
    try {
      localStorage.setItem(
        AGENT_STATE_KEY(pageId),
        JSON.stringify({
          open: agentOpen,
          tab: agentTab,
          url: agentInitUrl || "",
          edit: agentEditContent || "",
        }),
      );
    } catch {}
  }, [agentOpen, agentTab, agentInitUrl, agentEditContent, pageId]);
  // viewTopic 按会话记忆：切换会话恢复、变更时显式保存（避免跨会话串写）
  const saveViewTopic = useCallback(
    (sid: string, topic: string) => {
      try {
        const m = JSON.parse(
          localStorage.getItem(VIEW_TOPIC_KEY(pageId)) || "{}",
        );
        if (topic) m[sid] = topic;
        else delete m[sid];
        localStorage.setItem(VIEW_TOPIC_KEY(pageId), JSON.stringify(m));
      } catch {}
    },
    [pageId],
  );
  const changeViewTopic = useCallback(
    (topic: string) => {
      setViewTopic(topic);
      saveViewTopic(activeId, topic);
    },
    [activeId, saveViewTopic],
  );
  useEffect(() => {
    try {
      const m = JSON.parse(
        localStorage.getItem(VIEW_TOPIC_KEY(pageId)) || "{}",
      );
      setViewTopic(m[activeId] || "");
    } catch {
      setViewTopic("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, pageId]);
  /** 当前会话 View 文章简介（生成完整后由 AI 提炼并记忆，后续对话引用省 token） */
  const [viewIntro, setViewIntro] = useState("");
  const saveViewIntro = useCallback(
    (sid: string, topic: string, intro: string) => {
      try {
        const m = JSON.parse(
          localStorage.getItem(VIEW_INTRO_KEY(pageId)) || "{}",
        );
        m[sid] = { topic, intro, time: Date.now() };
        localStorage.setItem(VIEW_INTRO_KEY(pageId), JSON.stringify(m));
      } catch {}
    },
    [pageId],
  );
  // viewIntro 按会话 + 话题恢复：切换会话/话题变更时同步（话题不匹配则不注入旧简介）
  useEffect(() => {
    try {
      const m = JSON.parse(
        localStorage.getItem(VIEW_INTRO_KEY(pageId)) || "{}",
      );
      const e = m[activeId];
      setViewIntro(e && e.topic === viewTopic ? String(e.intro || "") : "");
    } catch {
      setViewIntro("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, pageId, viewTopic]);
  const [agentKbOpen, setAgentKbOpen] = useState<
    | {
        nonce: number;
        entry: { id: string; name: string; content: string; createdAt: number };
      }
    | undefined
  >();
  /** 本会话产物（文章/文档/搜索/知识条/图片/笔记）；View 内容也是其中一项 */
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<
    string | undefined
  >();
  const refreshArtifacts = useCallback(() => {
    setArtifacts(listArtifacts(pageId, activeId));
  }, [pageId, activeId]);
  const deleteArtifact = useCallback(
    (id: string) => {
      removeArtifact(pageId, activeId, id);
      setArtifacts(listArtifacts(pageId, activeId));
      setActiveArtifactId((cur) => (cur === id ? undefined : cur));
    },
    [pageId, activeId],
  );
  /** Agent 面板浏览完成（文章/网页）→ 落库为产物并选中（View 合并进产物的关键一环） */
  const onBrowseArtifact = useCallback(
    (input: BrowseArtifactInput) => {
      const art = upsertArtifact(pageId, { sessionId: activeId, ...input });
      setArtifacts(listArtifacts(pageId, activeId));
      setActiveArtifactId(art.id);
    },
    [pageId, activeId],
  );
  // 切会话 / 首次加载：幂等回填历史 View 文章为产物，并刷新列表
  useEffect(() => {
    migrateArtifactsFromSearchCache(pageId);
    setArtifacts(listArtifacts(pageId, activeId));
  }, [pageId, activeId]);
  const [agentWidth, setAgentWidth] = useState(() => {
    // 拖拽允许范围 [300, 视口-360]（给聊天区留空间），这里保持一致，避免拖宽后刷新被丢弃
    const maxW =
      typeof window === "undefined"
        ? 520
        : Math.max(320, window.innerWidth - 360);
    try {
      const saved = Number(localStorage.getItem("kimo_ai_agent_width"));
      if (saved >= 300 && saved <= maxW) return saved;
    } catch {}
    if (typeof window === "undefined") return 384;
    return Math.min(520, Math.max(320, Math.round(window.innerWidth * 0.3)));
  });
  const [attachedFile, setAttachedFile] = useState("");
  const [searching, setSearching] = useState(false);
  /** 分段搜索进度（阶段文字 + 子查询进度） */
  const [searchPlan, setSearchPlan] = useState<SearchProgress | null>(null);
  /** 思考状态（仅展示层）：只表达「正在想 / 想了多久」，模型原文不进 DOM / 存储 */
  const [liveThinking, setLiveThinking] = useState(false);
  const thinkRef = useRef({ active: false, visible: false, start: 0 });
  /** 当前轮次在对话中展示的搜索结果（auto 折叠结果卡，点击在新标签打开来源，非 view 入口） */
  const [dialogResults, setDialogResults] = useState<
    { title: string; url: string; source: string }[]
  >([]);
  /** 知识库刷新钩子：KB 上下文按需实时读取，这里只保留变更后的重渲染（自动选角已下线） */
  const [, setKbText] = useState("");
  const [chatFontSize, setChatFontSize] = useState<ChatFontSize>(() =>
    loadChatFontSize(),
  );
  /** 自定义头像：默认 null = 不展示头像（用户要求）；本机保存，支持上传图片/图片地址 */
  const [userAvatar, setUserAvatar] = useState<string | null>(() =>
    loadAvatar(pageId),
  );
  /** 实际生效头像：本机自定义优先，其次站点配置；两者都无时不渲染任何占位 */
  const avatar = userAvatar || config.avatar || undefined;
  useEffect(() => {
    setPageFavicon(avatar || settings.avatar || "/lumia-avatar.png");
  }, [avatar, settings.avatar]);
  const setAvatarPersist = (v: string) => {
    if (!saveAvatar(pageId, v)) return;
    setUserAvatar(loadAvatar(pageId));
    queueBackupSync("settings");
  };
  const clearAvatarPersist = () => {
    clearAvatar(pageId);
    setUserAvatar(null);
    queueBackupSync("settings");
  };
  const fontSizeCls =
    chatFontSize === "sm"
      ? "text-sm"
      : chatFontSize === "lg"
        ? "text-lg"
        : "text-body";
  /** TTS 总开关（默认关闭）：关闭时隐藏消息「朗读」按钮，不朗读 */
  const [ttsOn, setTtsOn] = useState<boolean>(() => loadTtsOn());
  // TTS 开启时提前加载 Live2D 运行时（口型同步与音频播放同一模块），空会话默认不加载
  useEffect(() => {
    if (ttsOn) preloadLive2dCore();
  }, [ttsOn]);
  const toggleTts = () => {
    setTtsOn((v) => {
      saveTtsOn(!v);
      return !v;
    });
  };
  /** TTS 音量（音频输出控制，默认中等；设置页已移除音量调节） */
  const [ttsVolume] = useState<TtsVolume>(() => loadTtsVolume());
  /** TTS 音色（voice 参数，edge-tts 免费中文神经语音） */
  const [ttsVoice, setTtsVoice] = useState<TtsVoice>(() => loadTtsVoice());
  const setTtsVoicePersist = (v: TtsVoice) => {
    setTtsVoice(v);
    saveTtsVoice(v);
  };
  /** TTS 来源：backend=内置音源（同源 Worker /api/tts）；thirdparty=第三方地址 */
  const [ttsSource, setTtsSource] = useState<TtsSource>(() => loadTtsSource());
  const setTtsSourcePersist = (v: TtsSource) => {
    setTtsSource(v);
    saveTtsSource(v);
  };
  /** 知识库保存目标（auto/本地/Notion）：配置 Notion 后 AI 保存自动双写到 Notion */
  const [kbStoreMode, setKbStoreMode] = useState<KnowledgeStoreMode>(() =>
    loadKbStoreMode(),
  );
  const changeKbStoreMode = (m: KnowledgeStoreMode) => {
    setKbStoreMode(m);
    saveKbStoreMode(m);
    queueBackupSync("settings"); // 设置变更 → 自动备份
  };
  /** 设置页「试听」：按当前配置播一段，验证 TTS 调用 + Live2D 口型 */
  const testTts = useCallback(() => {
    const text = "你好，我是你的 AI 助手，欢迎使用语音朗读。";
    const clean = text.replace(/[*_`#~>\[\]\(\)]/g, "");
    const url = resolveTtsAudioUrl(
      ttsSource,
      loadTtsAudioUrl(),
      ttsVoice,
      clean,
    );
    if (!url) {
      toast("请先配置音频 TTS 地址", "error");
      return;
    }
    stopSpeaking();
    if (l2dEnabled) {
      prepareSpeaking();
      applyL2dModelEmotion("happy");
    }
    const vol = ttsVolumeValue(ttsVolume);
    const onEnd = () => stopSpeaking();
    toast("正在试听…");
    // 与 playTTS 同一套兜底：优先缓存/AudioBuffer，失败后 <audio> 直连（第三方）→ 浏览器语音
    getTtsAudio({
      text: clean,
      voice: ttsVoice,
      source: ttsSource,
      thirdPartyUrl: loadTtsAudioUrl(),
    })
      .then((r) => {
        if (r?.arrayBuffer) {
          speakAudioBuffer(r.arrayBuffer, { volume: vol, onEnd });
          return;
        }
        if (
          ttsSource === "thirdparty" &&
          speakAudio(url, { volume: vol, onEnd })
        )
          return;
        speakWithBrowser(clean, { volume: vol, onEnd });
      })
      .catch(() => {
        speakWithBrowser(clean, { volume: vol, onEnd });
      });
  }, [ttsSource, ttsVoice, ttsVolume, l2dEnabled]);
  /** P4：不再让用户选档。旧设置（netMode / searchSpeed）只在读取时映射成默认深度，
   * 旧 key 保留、不做破坏性迁移；从未设置过时默认 D2。 */
  const legacyDepth = loadLegacyDepth();
  const browseAgentOn = legacyDepth === "D3"; // 旧 Deep 用户仍可打开浏览 Agent / 生成文章
  /** auto-knowledge：对话后自动学习人格笔记，越聊越贴合人设（默认开启） */
  const [personaKnowledge, setPersonaKnowledge] = useState(() =>
    loadPersonaKnowledge(pageId),
  );
  // 防并发：一次只跑一个后台人格学习任务
  const personaRunningRef = useRef(false);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [botMenuOpen, setBotMenuOpen] = useState(false);
  /** 模型切换下拉（portal 到 body，避免被 Agent 面板/移动弹层遮盖）；记录锚定位置 */
  const botBtnRef = useRef<HTMLButtonElement>(null);
  const [botMenuPos, setBotMenuPos] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const toggleBotMenu = () => {
    setBotMenuOpen((v) => {
      const nv = !v;
      if (nv) {
        const r = botBtnRef.current?.getBoundingClientRect();
        if (r) {
          const W = 240;
          const left = Math.min(r.left, window.innerWidth - W - 8);
          setBotMenuPos({
            left: Math.max(8, left),
            top: r.bottom + 4,
          });
        }
      }
      return nv;
    });
  };
  const [limitReached, setLimitReached] = useState(false);
  const [, setToolCalls] = useState<ChatToolCall[]>([]);
  // 工具卡已不再展示/持久化，仅保留 setter 供旧通道代码无副作用地调用

  // 卡片点击后强制重新触发浏览（避免同关键词二次点击不生效）
  const [agentSearchNonce, setAgentSearchNonce] = useState(0);
  const [dailyUsed, setDailyUsed] = useState(() => {
    const today = new Date().toISOString().slice(0, 10);
    try {
      return Number(
        localStorage.getItem(
          STORAGE_PREFIX + "daily_" + pageId + "_" + today,
        ) || 0,
      );
    } catch {
      return 0;
    }
  });
  const [memory, setMemory] = useState(() => loadMemory(pageId));
  const customApiEnabled = enableCustomApi !== false;
  const [consented, setConsented] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_PREFIX + "consent_" + pageId) === "1";
    } catch {
      return false;
    }
  });
  const bottomRef = useRef<HTMLDivElement>(null);
  const msgListRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 在途生成锁：send 的同步并发闸门（loading 是异步 state，挡不住快速连点） */
  const sendLockRef = useRef<{ id: string; sessionId: string } | null>(null);
  /** shell side（产物详情「让 AI 继续」）绕过 memo 的 send 引用 */
  const sendRef = useRef<
    (text?: string, opts?: { retry?: boolean }) => void
  >(() => {});
  // 卸载/切换会话（AICenter 用 key 重挂载）时中止进行中的流式请求，避免已卸载组件继续 setState（浪费网络/主线程）
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);
  const timerRef = useRef<ReturnType<typeof setInterval>>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const agentPanelRef = useRef<HTMLDivElement>(null);
  /** 「/」按钮 ref：收缩菜单与知识库选择层锚定在其上方 */
  const kbAnchorRef = useRef<HTMLButtonElement>(null);
  const active = sessions.find((s) => s.id === activeId) || sessions[0];
  const messages = active?.messages || [];
  /** 消息引用：供稳定反馈回调按索引读取最新消息（避免闭包捕获过期引用） */
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // Markdown 管线按需：空会话不下载；已有消息或开始生成时预取。
  // 有助手消息时先不挂载列表，等 chunk 就绪后一次性渲染，避免“纯文本 → Markdown”二次布局。
  const [markdownReady, setMarkdownReady] = useState<boolean>(() => isFusionMarkdownLoaded());
  const needsMarkdown = messages.some((m) => m.role === "assistant");
  useEffect(() => {
    if (!needsMarkdown && !streaming) return;
    let alive = true;
    preloadFusionMarkdown()
      .then(() => {
        if (alive) setMarkdownReady(true);
      })
      .catch(() => {
        if (alive) setMarkdownReady(true);
      });
    return () => {
      alive = false;
    };
  }, [needsMarkdown, streaming]);

  /** 反馈评分缓存：msgHash → rating，跨渲染持久（流式/长会话避免对每条历史消息反复 localStorage 读） */
  const ratingCacheRef = useRef<Map<string, 0 | 1 | -1>>(new Map());
  /**
   * 反馈评分预计算：仅 messages 变化时重建；命中缓存跳过 localStorage/hash；
   * 流式中正在增长的最后一条直接 0（尚未评价，无需查），避免每 tick 对新内容做 I/O。
   */
  const feedbackRatingMap = useMemo(() => {
    const cache = ratingCacheRef.current;
    const map: Record<number, 0 | 1 | -1> = {};
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== "assistant") continue;
      if (streaming && i === messages.length - 1) {
        map[i] = 0;
        continue;
      }
      const h = hashMessage(m.content);
      let r = cache.get(h);
      if (r === undefined) {
        r = getRating(pageId, h);
        cache.set(h, r);
        if (cache.size > 1000) cache.clear();
      }
      map[i] = r;
    }
    return map;
  }, [messages, pageId, streaming]);
  /**
   * 最近一条助手消息的结构化待选项：仅当内容指纹与持久化状态一致时展示，
   * 删除消息/切换话题后不会残留旧选项按钮。
   */
  const pendingChoiceForUi = useMemo(() => {
    if (streaming || loading) return null;
    const pending = loadPendingChoice(pageId);
    if (!pending || pending.status !== "pending") return null;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return null;
    return contentFingerprint(last.content) === pending.sourceMessageId
      ? pending
      : null;
  }, [messages, pageId, streaming, loading]);
  /** 消息「在 Agent 中打开」：切到产物面板并载入首个 URL（网页会落库成 web 产物） */
  const handleOpenAgent = useCallback((url: string | undefined) => {
    setAgentTab("artifacts");
    setAgentInitUrl(url);
    setAgentEditContent(undefined);
    setAgentOpen(true);
  }, []);

  /** 学习卡片动作：回到对话再发请求（全屏页挡着时也能直接开始） */
  const handleStudyAsk = useCallback((text: string) => {
    setMainView("chat");
    window.setTimeout(() => void sendRef.current(text), 50);
  }, []);

  /** 学习卡片 → 学习库（AI 后台数据） */
  const handleOpenStudy = useCallback((subjectId?: string) => {
    if (subjectId) setStudyFocusId(subjectId);
    setMainView("study");
    setAgentOpen(false);
  }, []);

  // Agent 面板宽度拖拽：拖拽期间直接改 DOM 宽度（不触发 React 重渲染），松手才提交 state
  const onResizeDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const el = agentPanelRef.current;
    if (!el) return;
    const startX = e.clientX;
    const startW = el.offsetWidth;
    const prevTransition = el.style.transition;
    el.style.transition = "none";
    const onMove = (ev: MouseEvent) => {
      const d = startX - ev.clientX;
      // 上限 = 视口 - 360（给聊天区留至少 360px），避免拖宽后面板/画布溢出屏幕
      const w = Math.min(
        Math.round(window.innerWidth - 360),
        Math.max(300, startW + d),
      );
      el.style.width = w + "px";
    };
    const onUp = () => {
      el.style.transition = prevTransition;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      // 安全宽度：拖拽结束时若面板被异常拖塌/拖出范围，钳回合法区间（防 canvas/角色塌陷）
      const w = el.offsetWidth;
      const safe = Math.max(
        300,
        Math.min(
          window.innerWidth - 360,
          Number.isFinite(w) && w > 0 ? w : 380,
        ),
      );
      setAgentWidth(safe);
      try {
        localStorage.setItem("kimo_ai_agent_width", String(safe));
      } catch {}
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, []);

  // 人设选择（多套人设由 BotEditorModal 配置；选中后覆盖默认 systemPrompt）
  const [activePromptIdx, setActivePromptIdx] = useState<number | null>(null);
  const allPrompts = (config.prompts || []).filter(
    (p: { systemPrompt: string }) => p.systemPrompt.trim(),
  );

  // 有效配置：本地自定义 API/提示词（开关开启时生效）> 选中人设 > 机器人默认（非管理员各自本地设置）
  const effLocal: LocalAIConfig = localCfg;
  const effCfg: AIChatConfig = mergeEffCfg(config, effLocal, activePromptIdx);
  const hasCustom = hasLocalApi(localCfg);

  // 联网搜索统一走 DeepSeek Search API：优先用「搜索数据源」里的专用 Key，
  // 留空则复用当前生效模型配置（多机器人/本机自定义模型都能取对 Key）
  const [, setSearchKeyTick] = useState(0);
  useEffect(() => {
    const onKey = () => setSearchKeyTick((n) => n + 1);
    window.addEventListener("kimo:searchkey:changed", onKey);
    return () => window.removeEventListener("kimo:searchkey:changed", onKey);
  }, []);
  useEffect(() => {
    setDeepseekKeyProvider(() => {
      const own = loadSearchApiKey().trim();
      if (own) return { endpoint: "https://api.deepseek.com", apiKey: own };
      return {
        endpoint: effCfg.endpoint || "",
        apiKey: effCfg.apiKey || "",
      };
    });
  }, [effCfg.endpoint, effCfg.apiKey]);
  /** 联网搜索是否可用（专用 Key 或 DeepSeek 模型 Key） */
  const deepseekReady =
    !!loadSearchApiKey().trim() ||
    (!!effCfg.apiKey && isDeepseekEndpoint(effCfg.endpoint));
  /** 满意度反馈：存储 + 偏好学习 + 搜索定式优化 */
  const handleFeedback = useCallback(
    (m: Message, rating: 1 | -1) => {
      const msgHash = hashMessage(m.content);
      const current = getRating(pageId, msgHash);
      const finalRating = current === rating ? 0 : rating;
      if (finalRating === 0) {
        const list = loadFeedback(pageId).filter((e) => e.msgHash !== msgHash);
        try {
          localStorage.setItem(`kimo_feedback_${pageId}`, JSON.stringify(list));
        } catch {}
        ratingCacheRef.current.delete(msgHash);
        toast("已取消反馈");
        return;
      }
      saveFeedbackEntry(pageId, {
        msgHash,
        rating: finalRating,
        query: "",
        model: effCfg.model,
        ts: Date.now(),
        searchResults: dialogResults.length,
      });
      ratingCacheRef.current.set(msgHash, finalRating);
      try {
        if (finalRating === 1) {
          const pattern = extractPositivePattern(m.content, "");
          if (pattern) {
            const existing = loadPersonaKnowledge(pageId);
            const lines = existing ? existing.split("\n").filter(Boolean) : [];
            lines.push(`用户偏好（来自 👍）：${pattern}`);
            savePersonaKnowledge(pageId, lines.slice(-12).join("\n"));
            queueBackupSync("persona"); // 人格笔记变更 → 自动备份
          }
          applyFeedbackToSearch(
            detectQueryType(m.content || ""),
            detectQueryLang(m.content || ""),
            1,
          );
        } else {
          const pattern = extractNegativePattern(m.content, "");
          if (pattern) {
            const oldMem = loadMemory(pageId);
            const newMem = compressMemory(
              oldMem,
              `用户 👎 的回答：${pattern}`,
              "",
            );
            saveMemory(pageId, newMem);
          }
          applyFeedbackToSearch(
            detectQueryType(m.content || ""),
            detectQueryLang(m.content || ""),
            -1,
          );
        }
      } catch {
        /* 偏好学习失败不阻塞 */
      }
      toast(finalRating === 1 ? "已标记为满意 ✓" : "已标记为不满意 ✗");
    },
    [pageId, effCfg.model, dialogResults.length, toast],
  );

  /** 稳定反馈回调：按索引从消息引用读取，避免每次渲染新建闭包击穿 MessageItem memo */
  const handleMessageFeedback = useCallback(
    (index: number, rating: 1 | -1) => {
      const m = messagesRef.current[index];
      if (m) handleFeedback(m, rating);
    },
    [handleFeedback],
  );

  // ---- Live2D 人格来源：默认「角色设定」（AI 以 Live2D 角色人格扮演）；无切换 UI，符合用户偏好 ----
  const [personaMode] = useState<Live2dPersonaMode>(() => loadPersonaMode());
  /** 角色设定档案生成中：阻止聊天并显示加载过程 */
  const [loreLoading, setLoreLoading] = useState(false);
  /** 当前 Live2D 角色（订阅 live2dCore 实际加载的模型；未加载时用配置/auto 解析结果兜底） */
  const [currentModel, setCurrentModel] = useState<string>(
    () => getState().modelName || resolveLive2dModel(settings.live2d_model),
  );
  const prevSpeechModel = useRef(currentModel);
  useEffect(() => {
    const unsub = subscribe(() => {
      const st = getState();
      if (st.modelName) setCurrentModel(st.modelName);
    });
    return unsub;
  }, []);
  useEffect(() => {
    if (currentModel) prevSpeechModel.current = currentModel;
  }, [currentModel]);
  /** 当前角色设定档案（role 模式作为人格来源；无档案/非 role 为 null） */
  const lore = useMemo(
    () =>
      personaMode === "role" && currentModel ? loadLore(currentModel) : null,
    [personaMode, currentModel],
  );
  /** role 模式注入 streamChat 的人格片段（避免每次渲染重复 build） */
  const lorePrompt = useMemo(() => {
    if (personaMode !== "role") return "";
    if (lore) return buildLorePrompt(lore);
    // 档案尚未生成/生成失败/auto 随机到无档案角色时：至少让 AI 认识自己是当前 Live2D 角色，不彻底回退助手人格
    const name = currentModel ? characterNameOf(currentModel) : "";
    return name
      ? `你是「${name}」，是对话界面中显示的 Live2D 虚拟角色。请始终以「${name}」的身份与用户自然互动，保持角色感（详细的角色设定档案整理完成后会自动补充）。当用户问你是谁、你的名字或来历时，直接告诉用户你就是「${name}」，不要说自己是通用 AI 助手。`
      : "";
  }, [personaMode, lore, currentModel]);
  const currentModelRef = useRef(currentModel);
  currentModelRef.current = currentModel;
  /** 正在把界面切换到「会话绑定角色」；期间暂停「界面 → 绑定」的反向同步，避免恢复被覆盖 */
  const characterRestoreRef = useRef<string | null>(null);
  // 会话切换 / 首次恢复：界面角色跟随会话绑定（失败则保持当前显示，请求仍以绑定为准）
  useEffect(() => {
    if (personaMode !== "role" || !l2dEnabled || !activeId) return;
    const fallback = currentModelRef.current;
    if (!fallback) return;
    const bound = resolveChatCharacter(activeId, fallback);
    if (!bound?.bound || !bound.model) return;
    if (getState().modelName === bound.model) return;
    characterRestoreRef.current = bound.model;
    loadModel(bound.model)
      .catch(() => {})
      .finally(() => {
        characterRestoreRef.current = null;
      });
  }, [activeId, l2dEnabled, personaMode]);
  // 角色同源：界面角色变化（设置切换 / AI 自动选角 / 角色库切换）时同步写入当前会话绑定，
  // 避免「界面是 B、会话绑定还是 A、提示词用 A 的设定」。
  useEffect(() => {
    if (personaMode !== "role" || !activeId || !currentModel) return;
    // 只挡「正在恢复的那一个模型」；恢复窗口内的用户/AI 选角是新的意图，必须继续落绑定
    if (characterRestoreRef.current === currentModel) return;
    const bound = resolveChatCharacter(activeId, currentModel);
    if (bound?.bound && bound.model === currentModel) return;
    if (bound?.bound) {
      rebindChatCharacter(activeId, currentModel);
      logContextDiagnostic("context.session.switch", {
        conversationId: pageId,
        sessionId: activeId,
        reason: "character_changed",
        from: bound.characterId,
        model: currentModel,
      });
      return;
    }
    bindChatCharacter(activeId, currentModel);
  }, [activeId, currentModel, pageId, personaMode]);
  /** 已尝试自动搜索过的模型（避免重复触发；角色切换并发时也不会被跳过） */
  const loreProcessedRef = useRef<Set<string>>(new Set());
  const effCfgRef = useRef(effCfg);
  effCfgRef.current = effCfg;

  const dailyLimit = effCfg.dailyLimit || config.dailyLimit || 0;
  const dailyRemaining =
    dailyLimit > 0 ? Math.max(0, dailyLimit - dailyUsed) : -1;

  // 本机存储写失败（配额满/隐私模式）：顶部横幅提示 + 一键导出，避免静默丢会话
  const [storageError, setStorageError] = useState<string | null>(null);
  useEffect(
    () => onStorageError((key) => setStorageError(key || "localStorage")),
    [],
  );
  const exportSessionsBackup = useCallback(() => {
    const payload = serializeBackup("sessions");
    const blob = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lumia-sessions-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, []);

  // 性能优化：流式期间每条 chunk 都会更新会话 → localStorage 写入改防抖（300ms 合并），
  // 避免同步 setItem 高频执行阻塞主线程；卸载时兜底 flush 最新状态
  const sessionsRef = useRef<Session[]>(sessions);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);
  const flushSessions = useCallback(() => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    try {
      localStorage.setItem(
        SESSION_STORAGE(pageId),
        JSON.stringify(sessionsRef.current),
      );
    } catch {
      notifyStorageError(SESSION_STORAGE(pageId));
    }
    queueBackupSync("sessions"); // 会话变更 → 自动备份到 Notion（长防抖合并）
  }, [pageId]);
  const persistSessions = useCallback(
    (next: Session[]) => {
      // 立即更新 ref（保证 flush/卸载读到最新），写入延迟合并
      sessionsRef.current = next;
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
      persistTimerRef.current = setTimeout(flushSessions, 300);
    },
    [flushSessions],
  );
  useEffect(() => {
    // 刷新/关闭页面/切到后台：立即落盘，避免 300ms 防抖窗口内的最后一条消息丢失
    const flushOnHide = () => {
      if (document.visibilityState === "hidden") flushSessions();
    };
    window.addEventListener("pagehide", flushSessions);
    document.addEventListener("visibilitychange", flushOnHide);
    return () => {
      window.removeEventListener("pagehide", flushSessions);
      document.removeEventListener("visibilitychange", flushOnHide);
    };
  }, [flushSessions]);
  useEffect(() => {
    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
      try {
        localStorage.setItem(
          SESSION_STORAGE(pageId),
          JSON.stringify(sessionsRef.current),
        );
      } catch {}
    };
  }, [pageId]);

  const saveSessions = useCallback(
    (next: Session[]) => {
      setSessions(next);
      persistSessions(next);
    },
    [persistSessions],
  );

  // 按会话 id 写入消息：send 在发起时锁定会话，异步回调（流式/重试/工具）不会写错会话
  const updateSession = useCallback(
    (sessionId: string, mut: (msgs: Message[]) => Message[]) => {
      setSessions((prev) => {
        const next = prev.map((s) => {
          if (s.id !== sessionId) return s;
          const msgs = mut(s.messages);
          // 首次对话自动根据用户消息设置标题
          const title =
            s.title === "新对话" && msgs.length && msgs[0].role === "user"
              ? msgs[0].content.slice(0, 20)
              : s.title;
          return { ...s, messages: msgs, title, updatedAt: Date.now() };
        });
        persistSessions(next);
        return next;
      });
    },
    [persistSessions],
  );

  // 更新当前会话消息：用函数式 setState 避免异步流式回调里的旧闭包导致消息丢失
  const updateActive = useCallback(
    (mut: (msgs: Message[]) => Message[]) => {
      updateSession(activeId, mut);
    },
    [activeId, updateSession],
  );

  /**
   * 生成式 UI 动作入口：按钮 / 表单最终都走这里。
   * 保存卡片、评分等写操作全部调用原有 srs/study 业务函数；
   * 表单提交则把内容作为下一条用户消息回传，继续同一会话。
   */
  const handleGenUIAction = useCallback(
    (event: GenUIActionEvent) => {
      void (async () => {
        if (l2dEnabled) applyL2dEmotion("thinking");
        const result = await runGenUIAction(event, {
          conversationId: pageId,
          sessionId: activeId,
          openStudy: (subjectId) => handleOpenStudy(subjectId),
        });
        if (result.kind === "message" && result.relay) {
          // 上一条还在生成：明确告知，避免点了像没反应
          if (sendLockRef.current) {
            toast("AI 正在回复上一条消息，稍后再点这个按钮", "info");
            if (l2dEnabled) applyL2dEmotion("thinking");
            return;
          }
          toast("已交给 AI 继续", "success");
          void sendRef.current(result.relay);
          return;
        }
        // 生成式 UI 保存成功后，把标准学习卡补进当前消息：
        // 卡片样式与工具生成的卡片一致，也直接带可用的复习入口。
        if (result.card) {
          const card = result.card;
          updateActive((prev) => {
            const last = prev[prev.length - 1];
            if (!last || last.role !== "assistant") return prev;
            const cards = last.studyCards || [];
            if (
              cards.some(
                (item) =>
                  item.kind === card.kind &&
                  item.subjectId === card.subjectId &&
                  item.nodeId === card.nodeId,
              )
            ) {
              return prev;
            }
            return [
              ...prev.slice(0, -1),
              { ...last, studyCards: [...cards, card] },
            ];
          });
        }
        if (result.message) {
          toast(result.message, result.ok ? "success" : "error");
        }
        if (l2dEnabled) {
          applyL2dEmotion(result.ok ? "happy" : "sad");
        }
      })();
    },
    [
      pageId,
      activeId,
      handleOpenStudy,
      toast,
      l2dEnabled,
      applyL2dEmotion,
      updateActive,
    ],
  );

  /** 打开设置页：错误块、状态栏等处的统一入口（设置已迁到侧边栏独立页面） */
  const openSettingsPage = useCallback(() => {
    setMainView("settings");
    setAgentOpen(false);
  }, []);

  /** 失败消息重试：原地移除错误消息，复用原用户消息重新生成（不重复插入用户气泡） */
  /** 思考过程回调：只记录「正在思考」与起始时间，模型原文一律丢弃（OOC，不进 DOM/存储） */
  const onThinkChunk = () => {
    const st = thinkRef.current;
    if (!st.active) {
      st.active = true;
      st.start = Date.now();
    }
    if (!st.visible) {
      st.visible = true;
      setLiveThinking(true);
    }
  };
  /** 清空本轮的思考展示状态（耗时已在结束时写入展示缓存） */
  const resetThinking = () => {
    thinkRef.current = { active: false, visible: false, start: 0 };
    setLiveThinking(false);
  };

  const retryAssistant = useCallback(
    (index: number) => {
      const msgs = messagesRef.current;
      let text = "";
      for (let i = index - 1; i >= 0; i--) {
        if (msgs[i].role === "user") {
          text = msgs[i].content;
          break;
        }
      }
      if (!text) return;
      updateActive((prev) => prev.filter((m, i) => !(i === index && m.error)));
      window.setTimeout(() => void sendRef.current(text, { retry: true }), 30);
    },
    [updateActive],
  );

  /** 把学习卡片挂到当前回复（工具开始时先占位，结束原地替换，实现「实时出现」） */
  const pushStudyCard = useCallback(
    (ref: StudyChatCardRef) => {
      updateActive((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant") {
          return [
            ...prev.slice(0, -1),
            { ...last, studyCards: [...(last.studyCards || []), ref] },
          ];
        }
        return [
          ...prev,
          { role: "assistant" as const, content: "", studyCards: [ref] },
        ];
      });
    },
    [updateActive],
  );

  /** 工具结束：用真实引用替换最后一张占位卡；失败则把原因写在同位置 */
  const settleStudyCard = useCallback(
    (ref: StudyChatCardRef | null, error?: string) => {
      updateActive((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== "assistant" || !last.studyCards?.length) {
          return ref
            ? [...prev, { role: "assistant" as const, content: "", studyCards: [ref] }]
            : prev;
        }
        const cards = [...last.studyCards];
        let hit = -1;
        for (let i = cards.length - 1; i >= 0; i--) {
          if (cards[i].pending) {
            hit = i;
            break;
          }
        }
        if (hit < 0) {
          if (!ref) return prev;
          cards.push(ref);
        } else if (ref) {
          cards[hit] = ref;
        } else {
          cards[hit] = {
            ...cards[hit],
            pending: false,
            error: error || "生成失败，可重试",
          };
        }
        return [...prev.slice(0, -1), { ...last, studyCards: cards }];
      });
    },
    [updateActive],
  );

  const newSession = useCallback(() => {
    // 切走前保留当前会话草稿；新会话从空输入开始
    sessionDraftsRef.current[activeId] = input;
    const s: Session = {
      id: uid(),
      title: "新对话",
      messages: [],
      createdAt: Date.now(),
    };
    // 新会话立即绑定当前界面角色：避免首个请求只有「显示名称」没有角色标识
    if (personaMode === "role" && currentModel) {
      bindChatCharacter(s.id, currentModel);
    }
    saveSessions([s, ...sessions]);
    setActiveId(s.id);
    setInput("");
    setKbAttachments([]);
    setStick(true);
    setSidebarOpen(false);
    setLimitReached(false);
    setMainView("chat"); // 新建会话 → 回到对话页
    setAgentOpen(false);
    // 新建会话：清空上一会话遗留的工具卡/内嵌浏览/搜索结果等临时状态
    setToolCalls([]);
    setDialogResults([]);
    setAgentKbOpen(undefined);
    setAgentEditContent(undefined);
    setAgentInitUrl(undefined);
    setAgentSearchNonce((n) => n + 1);
    setKbPickerOpen(false);
    setArtifacts([]);
    setActiveArtifactId(undefined);
  }, [
    activeId,
    input,
    sessions,
    saveSessions,
    personaMode,
    currentModel,
  ]);

  const selectSession = useCallback(
    (id: string) => {
      // 在途请求仍属于发起它的会话（send 已锁定 sessionId），这里只记录一次切换事实，
      // 便于排查「回复出现在新会话」类问题：正常情况下不会发生。
      if (id !== activeId && sendLockRef.current) {
        logContextDiagnostic("context.session.switch", {
          conversationId: pageId,
          from: sendLockRef.current.sessionId,
          to: id,
          inflight: true,
        });
      }
      if (id !== activeId) {
        // 每个会话保留自己的草稿；知识库附件属于当前待发消息，不跨会话带走
        sessionDraftsRef.current[activeId] = input;
        setInput(sessionDraftsRef.current[id] || "");
        setKbAttachments([]);
        // 清理上一会话的临时工具/检索状态，避免串到另一个会话
        setToolCalls([]);
        setDialogResults([]);
        setAgentKbOpen(undefined);
        setAgentEditContent(undefined);
        setAgentInitUrl(undefined);
        setKbPickerOpen(false);
      }
      setActiveId(id);
      // 角色同源：界面切换由 activeId 的恢复 effect 处理（见 characterRestoreRef），这里只记录
      setStick(true);
      setSidebarOpen(false);
      setMainView("chat"); // 点击会话 → 无论当前在哪个全屏页都回到对话
      setAgentOpen(false);
    },
    [activeId, input, pageId],
  );

  const deleteSession = useCallback(
    (id: string) => {
      const rest = sessions.filter((s) => s.id !== id);
      // 删掉最后一个会话时立即补一个空会话，避免 activeId 指向已删除项
      const next = rest.length
        ? rest
        : [
            {
              id: uid(),
              title: "新对话",
              messages: [],
              createdAt: Date.now(),
            },
          ];
      saveSessions(next);
      delete sessionDraftsRef.current[id];
      // 删除正在生成的会话：中止本轮请求，避免后台继续写已删除的会话
      if (sendLockRef.current?.sessionId === id) {
        abortRef.current?.abort();
        abortRef.current = null;
      }
      if (id === activeId) {
        const nextId = next[0].id;
        setActiveId(nextId);
        setInput(sessionDraftsRef.current[nextId] || "");
        setKbAttachments([]);
      }
      clearSessionArtifacts(pageId, id);
      // 会话导图按会话隔离：删会话同时删掉它的导图，避免残留数据被新会话误用
      removeMindMap(pageId, id);
    },
    [sessions, activeId, saveSessions, pageId],
  );

  /** 工作区条目 → 对应原文：资料进知识库页、学习进学习库、产物进产物面板（跨会话自动切换） */
  const handleOpenWorkspaceItem = useCallback(
    (item: WorkspaceItem) => {
      if (item.kind === "material") {
        const entry = loadKbEntries().find((e) => e.id === item.ref.id);
        if (!entry) return;
        setAgentKbOpen({
          nonce: Date.now(),
          entry: {
            id: entry.id,
            name: entry.name,
            content: entry.content,
            createdAt: entry.createdAt,
          },
        });
        setKbPaneTab("kb");
        setMainView("kb");
        setAgentOpen(false);
        return;
      }
      if (item.kind === "study") {
        setStudyFocusId(item.ref.id);
        setMainView("study");
        setAgentOpen(false);
        return;
      }
      const targetSession = item.ref.sessionId;
      if (targetSession && targetSession !== activeId) {
        // 产物按会话隔离：先切到所属会话，再交给产物面板定位
        selectSession(targetSession);
      }
      setAgentTab("artifacts");
      setActiveArtifactId(item.ref.id);
      setMainView("chat");
      setAgentOpen(true);
    },
    [activeId, selectSession],
  );

  // 侧边栏会话拖拽排序（HTML5 DnD，桌面端）：拖动卡片重排，顺序随 sessions 持久化；重命名中禁止拖拽
  const handleSessionDragStart = useCallback(
    (e: React.DragEvent, idx: number) => {
      if (editingSessionId) {
        e.preventDefault();
        return;
      }
      setDragIdx(idx);
      try {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(idx));
      } catch {}
    },
    [editingSessionId],
  );
  const handleSessionDragOver = useCallback(
    (e: React.DragEvent, idx: number) => {
      e.preventDefault();
      if (dragOverIdx !== idx) setDragOverIdx(idx);
    },
    [dragOverIdx],
  );
  const handleSessionDrop = useCallback(
    (e: React.DragEvent, toIdx: number) => {
      e.preventDefault();
      const from = dragIdx;
      setDragIdx(null);
      setDragOverIdx(null);
      if (from === null || from === toIdx) return;
      setSessions((prev) => {
        if (from < 0 || from >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.splice(Math.min(toIdx, next.length), 0, moved);
        persistSessions(next);
        return next;
      });
    },
    [dragIdx, persistSessions],
  );
  const handleSessionDragEnd = useCallback(() => {
    setDragIdx(null);
    setDragOverIdx(null);
  }, []);

  useEffect(() => {
    if (activeId && !sessions.find((s) => s.id === activeId))
      setActiveId(sessions[0].id);
  }, [activeId, sessions]);

  const isNearBottom = () => {
    const el = msgListRef.current;
    if (!el) return true;
    // 沉浸模式消息区只有 ~300px 高，120px 阈值会把一次上滑仍判成"在底部"并强行拉回，
    // 表现为滚不动/跳动；这里用更小的阈值，保证用户轻微上滑就能脱离自动跟随。
    const threshold = live2dImmersive ? 16 : 120;
    return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  };
  // stick 的 ref 副本：让 autoScroll 回调保持稳定（不随 stick 重建），避免 focus effect 反复重绑定
  const stickRef = useRef(stick);
  stickRef.current = stick;
  /** 性能优化：直接对消息容器 scrollTop 赋值（替代 scrollIntoView），避免同步布局/页面级滚动 */
  const autoScroll = useCallback(() => {
    // stick 由用户滚动位置维护：只有用户仍在底部附近时才自动跟随，
    // 向上翻阅历史时不会被新消息强行拉回。
    if (!stickRef.current) return;
    const el = msgListRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);
  const onScroll = useCallback(() => {
    // 用户回到底部附近时恢复自动跟随；离开底部则停止跟随。
    const near = isNearBottom();
    setStick((prev) => (prev === near ? prev : near));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live2dImmersive]);
  useEffect(() => {
    if (stick) autoScroll();
    // 学习卡片作为消息流的一部分：开始/揭晓/推进时同样跟随到底部，
    // 保证卡片展开后操作区仍在视野内（列表位置保持由 stick 控制）
  }, [
    messages,
    stick,
    autoScroll,
    learning.status,
    learning.index,
    learning.revealed,
    live2dImmersive,
  ]);

  // 手机沉浸：展开/收起全文、卡内容变化时高度会变，保持底部对齐（用户上滑阅读时不打扰）
  useEffect(() => {
    if (!live2dImmersive) return;
    const el = msgListRef.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) autoScroll();
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [live2dImmersive, autoScroll]);

  // 手机键盘（依赖数组：autoScroll 稳定后只绑定一次，不再每次渲染重新绑定/解绑）
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onFocus = () => {
      if (live2dImmersive) return;
      setStick(true);
      setTimeout(autoScroll, 300);
    };
    el.addEventListener("focus", onFocus);
    return () => el.removeEventListener("focus", onFocus);
  }, [autoScroll, live2dImmersive]);

  useEffect(() => {
    if (cooldown <= 0) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      try {
        localStorage.removeItem(STORAGE_PREFIX + "cooldown_" + pageId);
      } catch {}
      return;
    }
    timerRef.current = setInterval(() => setCooldown((c) => c - 1), 1000);
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [cooldown, pageId]);

  const playTTS = useCallback(
    (text: string, idx: number) => {
      // TTS 总开关关闭时不朗读（隐藏按钮兜底）
      if (!ttsOn) return;
      if (speakingIdx === idx) {
        ttsPlayRef.current++; // 使 in-flight 合成作废
        stopBrowserSpeak();
        stopSpeaking();
        setSpeakingIdx(-1);
        return;
      }
      setSpeakingIdx(idx);
      // 朗读用「清洗后的对话文字」：去 [表情:]/[工具指令] 标签 + Markdown 符号 + 多余空白
      // （cleanTtsText 与 TTS 缓存共用同一清洗，保证缓存 key 一致），避免读出“表情冒号 happy”等
      const clean = cleanTtsText(text);
      // 朗读时也触发 Live2D 表情/动作指令：用「原始文本」（含 [表情:]/[PARAM:]/[LOOK:] 等，
      // 尚未被清洗）让角色在朗读时同步表演——AI 对话里的隐藏指令被 TTS 朗读调用
      if (l2dEnabled) {
        // 朗读意图：表情动画不覆盖嘴部开合（lipSync 优先）+ 口型准备态微张
        prepareSpeaking();
        applyActionCommands(text);
        const te = parseEmotionTag(text);
        applyL2dModelEmotion(te || detectReplyEmotion(text));
      }
      const vol = ttsVolumeValue(ttsVolume);
      const thirdPartyUrl = loadTtsAudioUrl();
      // 音频 TTS（真实波形驱动口型）：按来源解析 URL
      const url = resolveTtsAudioUrl(ttsSource, thirdPartyUrl, ttsVoice, clean);
      if (!url) {
        toast("请先配置音频 TTS 地址", "error");
        setSpeakingIdx(-1);
        return;
      }
      const token = ++ttsPlayRef.current;
      const onEnd = () => {
        stopSpeaking();
        setSpeakingIdx(-1);
      };
      // 合成失败兼底：第三方地址先试 <audio> 直连，否则用浏览器内置语音（保证能出声）
      const playFallback = () => {
        if (
          ttsSource === "thirdparty" &&
          speakAudio(url, { volume: vol, onEnd })
        )
          return;
        speakWithBrowser(clean, { volume: vol, onEnd });
      };
      // 速度优化：命中 TTS 缓存 → decode 后的 AudioBuffer 秒播（0 网络请求 + 口型第一帧即同步）；
      // 未命中 → 合成后同样走 AudioBuffer（播放起点精确），同时写缓存供下次秒播
      getTtsAudio({
        text: clean,
        voice: ttsVoice,
        source: ttsSource,
        thirdPartyUrl,
      })
        .then((r) => {
          if (token !== ttsPlayRef.current) return; // 已被新朗读/停止取代
          if (r?.arrayBuffer) {
            speakAudioBuffer(r.arrayBuffer, { volume: vol, onEnd });
          } else {
            // 合成失败（后端 502 / 被拦 / 解码失败）→ 兼底，避免“没声音”
            playFallback();
          }
        })
        .catch(() => {
          if (token === ttsPlayRef.current) playFallback();
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [speakingIdx, l2dEnabled, ttsOn, ttsVolume, ttsVoice, ttsSource],
  );

  // 知识库文本：同步读取本机知识条目（不再拉文章/分类，零网络开销）
  const refreshKb = useCallback(async () => {
    try {
      setKbText(
        formatKbEntriesForContext(
          loadKbEntries().map((e) => ({ title: e.name, content: e.content })),
        ),
      );
    } catch {
      setKbText("");
    }
  }, []);

  // ---- Notion 同步：同步状态（侧滑栏加载图标）+ 初次同步 + 恢复重载（多端收敛）+ 卸载兜底 flush ----
  const [syncStatus, setSyncStatus] = useState<BackupSyncStatus>(() => ({
    state: "idle",
  }));
  useEffect(() => subscribeBackupSync(setSyncStatus), []);
  // 页面加载/刷新同步：双向收敛——拉取云端最新合并到本机 + 本机有而云端空则推送填充
  // （不依赖 getInitialSynced：即使首次推送失败/遗漏，刷新也会把本机数据推上云端）
  useEffect(() => {
    if (!hasNotionCfg()) return;
    void syncOnRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 移动端：从后台切回前台时自动同步一次（手机上长时间挂后台的数据也能同步，1 分钟内不重复）
  useEffect(() => {
    let lastVisSync = 0;
    const onVis = () => {
      if (document.visibilityState !== "visible" || !hasNotionCfg()) return;
      const now = Date.now();
      if (now - lastVisSync < 60_000) return;
      lastVisSync = now;
      void syncOnRefresh();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onRestored = () => {
      setMemory(loadMemory(pageId));
      setPersonaKnowledge(loadPersonaKnowledge(pageId));
      setKbStoreMode(loadKbStoreMode());
      refreshKb();
      // 多端收敛：会话历史同步后重新载入（其他设备的会话立即出现）
      try {
        const r = localStorage.getItem(SESSION_STORAGE(pageId));
        if (r) {
          const p = JSON.parse(r);
          if (Array.isArray(p) && p.length) setSessions(p);
        }
      } catch {
        /* 忽略 */
      }
    };
    window.addEventListener("kimo:backup:restored", onRestored);
    return () => window.removeEventListener("kimo:backup:restored", onRestored);
  }, [pageId, refreshKb]);
  // 配置 Notion 后：重置知识库保存目标为 auto（消除残留 local，创建/编辑自动同步）+ 刷新 KB 视图
  useEffect(() => {
    const onConfigured = () => {
      setKbStoreMode(loadKbStoreMode());
      refreshKb();
    };
    window.addEventListener("kimo:notion:configured", onConfigured);
    window.addEventListener("kimo:notion:cleared", onConfigured);
    return () => {
      window.removeEventListener("kimo:notion:configured", onConfigured);
      window.removeEventListener("kimo:notion:cleared", onConfigured);
    };
  }, [refreshKb]);
  useEffect(() => {
    const onUnload = () => {
      void flushBackupSync(); // 离开/刷新前把待同步分类刷完（本地已即时落盘，此为云端兜底）
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
    };
  }, []);

  // ---- 首次自动搜索（Live2D 角色设定）：role 模式 + 当前角色还没有档案时，自动搜索资料并写入知识库 ----
  const autoBuildLoreRef = useRef<((model: string) => Promise<void>) | null>(
    null,
  );
  /** 自动搜索角色资料 + AI 生成「人物世界观·人格档案」→ 写入本地档案 + 存入知识库 */
  const autoBuildLore = useCallback(
    async (model: string) => {
      const name = characterNameOf(model);
      if (!name) return;
      setLoreLoading(true);
      try {
        const query = loreSearchQuery(name, model);
        let webText = "";
        try {
          webText = query ? await webSearchWithContent(query, 4, 1800) : "";
        } catch {
          webText = "";
        }
        const draft = await deriveLive2dLore(effCfgRef.current, name, webText);
        if (!draft) {
          toast(`未能自动搜索「${name}」的角色资料，将按其已知设定回答`);
          return;
        }
        const loreObj: Live2dLore = {
          model,
          name,
          ...draft,
          searched: !!webText,
          updatedAt: Date.now(),
        };
        saveLore(model, loreObj);
        // 知识库隔离：默认不把角色档案混入用户知识库（设置里可开启「写入知识库」）
        if (loadLoreToKb()) {
          try {
            saveKbEntry(`「${name}」角色设定档案`, loreToText(loreObj));
          } catch {}
          refreshKb();
          toast(`已整理「${name}」角色设定档案并存入知识库`, "success");
        } else {
          toast(`已整理「${name}」角色设定档案（可在知识库查看）`, "success");
        }
      } finally {
        setLoreLoading(false);
        // 通知订阅组件（LoreDetail 角色资料面板）重新读档案：生成完成后自动显示新档案，
        // 无需用户重开面板（否则一直显示「暂无档案」误以为无法切换角色档案）
        emitLive2dState();
      }
    },
    [refreshKb, toast],
  );
  // 让 effect 始终调用最新的 autoBuildLore（避免 effCfg 引用变化导致 effect 反复触发）
  autoBuildLoreRef.current = autoBuildLore;
  // 首次自动搜索 effect：role 模式 + 当前角色还没有档案 → 自动搜索资料并写入知识库
  // 用 Set 记录已尝试模型：即使上一个角色的搜索仍在进行，新角色出现也会被单独触发（不会因并发被跳过）
  useEffect(() => {
    // 同意规则后才自动生成角色设定（避免未同意就开始搜索/提示突兀）
    if (!consented || personaMode !== "role" || !l2dEnabled || !currentModel)
      return;
    if (loadLore(currentModel)) {
      loreProcessedRef.current.add(currentModel);
      return;
    }
    if (loreProcessedRef.current.has(currentModel)) return;
    loreProcessedRef.current.add(currentModel);
    autoBuildLoreRef.current?.(currentModel).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personaMode, l2dEnabled, currentModel, consented]);

  // 知识库默认启用，初始加载时刷新
  useEffect(() => {
    refreshKb();
  }, [refreshKb]);

  // 会话重命名
  const startRename = useCallback((e: React.MouseEvent, s: Session) => {
    e.stopPropagation();
    setEditingSessionId(s.id);
    setEditTitle(s.title);
  }, []);
  /** 会话上下文菜单：右键 / 长按 / 键盘操作打开，统一承载重命名与删除 */
  const openSessionMenuAt = useCallback((id: string, r: DOMRect) => {
    const w = 152;
    const h = 96;
    const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    const top =
      r.bottom + h + 8 < window.innerHeight
        ? r.bottom + 6
        : Math.max(8, r.top - h - 6);
    setSessionMenu({ id, left, top });
  }, []);
  const commitRename = useCallback(() => {
    if (editingSessionId) {
      saveSessions(
        sessions.map((x) =>
          x.id === editingSessionId
            ? { ...x, title: editTitle.trim() || "新对话" }
            : x,
        ),
      );
    }
    setEditingSessionId(null);
  }, [editingSessionId, editTitle, sessions, saveSessions]);

  const learn = useCallback(
    (q: string, a: string) => {
      // 自动压缩记忆（合并同主题 + 限制条数/长度），防止 token 滥用
      const next = compressMemory(memory, q, a);
      setMemory(next);
      saveMemory(pageId, next);
      queueBackupSync("memory"); // AI 记忆变更 → 自动备份到 Notion
    },
    [memory, pageId],
  );

  // Markdown 文件上传解析
  const onUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttachedFile(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      if (inputRef.current) {
        setInput((prev) => (prev ? prev + "\n\n" : "") + text);
      }
    };
    reader.readAsText(file);
    if (fileRef.current) fileRef.current.value = "";
  }, []);

  const send = async (overrideText?: string, opts?: { retry?: boolean }) => {
    const t = (overrideText ?? input).trim();
    // 手机沉浸模式：角色资料生成在后台静默进行，不阻止手机聊天
    if (!t || loading || (loreLoading && !live2dImmersive) || cooldown > 0)
      return;

    // AI→Agent 语音触发：仅 Deep 模式（browseAgentOn）下，用户明确「打开/浏览 浏览器/网页/网站」
    // 才自动打开 Agent 网页 tab；**auto/fast 绝不自动打开 view 面板**（auto 走对话内搜索+结果卡）
    const browserCmd = t.match(
      /(?:打开|用|浏览)\s*(?:浏览器|网页|网站)\s*(?:搜索|查|找)?\s*(.+)?/,
    );
    const browserUrl = t.match(/(?:打开|浏览)\s*(https?:\/\/[^\s，,。]+)/);
    if ((browserCmd || browserUrl) && browseAgentOn) {
      const target = browserUrl?.[1] || browserCmd?.[1]?.trim();
      if (target) {
        const searchUrl = target.startsWith("http")
          ? target
          : `https://www.google.com/search?q=${encodeURIComponent(target)}`;
        setAgentInitUrl(searchUrl);
      }
      setAgentTab("artifacts");
      setAgentEditContent(undefined);
      setAgentOpen(true);
    }

    // 默认服务端 API 有限制；用户自定义 API 时解除次数/冷却限制
    if (!hasCustom) {
      if (dailyLimit > 0 && dailyUsed >= dailyLimit) {
        const msg: Message = {
          role: "assistant" as const,
          content: `今日额度已用完（${dailyLimit} 条/天）。可使用自定义 API 解除限制，或明天再试。`,
        };
        updateActive((prev) => [...prev, msg]);
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const newUsed = dailyUsed + 1;
      setDailyUsed(newUsed);
      try {
        localStorage.setItem(
          STORAGE_PREFIX + "daily_" + pageId + "_" + today,
          String(newUsed),
        );
      } catch {}
      const max = effCfg.maxMessages || 0;
      if (max > 0 && messages.length >= max) {
        setLimitReached(true);
        const msg: Message = {
          role: "assistant" as const,
          content: `单次对话已达上限（${max} 条）。可使用自定义 API 解除限制，或新建会话。`,
        };
        updateActive((prev) => [...prev, msg]);
        return;
      }
    }
    // 并发闸门：loading 是异步 state，快速连点/回车会在重渲染前再次进入 send，
    // 两条请求会写进同一条助手消息（内容交错、顺序错乱）。这里用 ref 同步判重。
    if (sendLockRef.current) {
      logContextDiagnostic("context.send.blocked", {
        conversationId: pageId,
        sessionId: sendLockRef.current.sessionId,
        reason: "in_flight",
      });
      return;
    }
    const sessionIdAtSend = activeId;
    const sendLockId = newId("send");
    sendLockRef.current = { id: sendLockId, sessionId: sessionIdAtSend };
    /** 本轮所有消息写入都锁定在发起时的会话：切到别的会话也不会把回复写进新会话 */
    const writeMessages = (mut: (msgs: Message[]) => Message[]) =>
      updateSession(sessionIdAtSend, mut);
    // 失败消息只用于界面提示，不进入 AI 上下文；重试时也不重复插入用户消息。
    // 上下文以会话快照为准（React 闭包里的 messages 可能落后一帧：
    // 快速连续发送/失败重试会漏掉最后一条助手回复，导致上下文缺一段）
    const sessionSnapshot =
      sessionsRef.current.find((s) => s.id === sessionIdAtSend)?.messages ??
      messages;
    const history = sessionSnapshot.filter((m) => !m.error);
    // 轮次标识：重试时复用原用户消息，普通发送生成新 messageId + turnId
    const previousUser = opts?.retry
      ? [...history].reverse().find((m) => m.role === "user")
      : undefined;
    const userMessageId = previousUser?.id || newId("msg");
    const turn = createTurn(pageId, {
      userMessageId,
      sessionId: sessionIdAtSend,
    });
    const user: Message = {
      role: "user" as const,
      content: t,
      id: userMessageId,
      turnId: previousUser?.turnId || turn.turnId,
      attachments: kbAttachments.length ? kbAttachments : undefined,
    };
    const allMsgs = opts?.retry ? history : [...history, user];
    // 长期记忆：只从用户本人明确陈述中抽取（问句、剧情虚构不写入）
    if (!opts?.retry) ingestUserMemory(pageId, t, userMessageId);
    // 结构化交互状态：用户只回「D」时，结合上一条助手消息的待选项解析成本轮事实，
    // 以 system 级说明注入，不修改用户消息内容。
    const pendingChoice = loadPendingChoice(pageId);
    const applicableChoice =
      pendingChoice && isPendingChoiceApplicable(pendingChoice, history)
        ? pendingChoice
        : null;
    if (pendingChoice && !applicableChoice) clearPendingChoice(pageId);
    const selectedChoice = applicableChoice
      ? resolveChoiceInput(t, { ...applicableChoice, status: "pending" })
      : null;
    const choiceNote =
      applicableChoice && selectedChoice
        ? buildChoiceInstruction(applicableChoice, selectedChoice)
        : "";
    // 选择结果落盘（含来源消息），刷新/重试后仍可追溯；下一轮若给出新选项会被覆盖
    if (applicableChoice && selectedChoice) {
      savePendingChoice(pageId, {
        ...applicableChoice,
        status: "selected",
        selectedOptionId: selectedChoice.id,
      });
    }
    // 角色身份单一来源：会话绑定优先；新会话/未绑定 → 用当前界面角色写入绑定，
    // 保证「界面角色 = 会话绑定角色 = 发给模型的角色设定」在每次请求时同源。
    const resolvedCharacter = resolveChatCharacter(sessionIdAtSend, currentModel);
    const chatCharacter = resolvedCharacter?.bound
      ? resolvedCharacter
      : bindChatCharacter(sessionIdAtSend, currentModel) || resolvedCharacter;
    // 绑定角色可能与本帧 UI 不同（例如角色工具刚切换过）：人格按绑定角色取，避免身份错配。
    // degraded 角色没有可用模型 → 不套用界面上其他角色的档案，只保留身份绑定。
    const boundLore =
      chatCharacter && chatCharacter.hasModel && chatCharacter.model
        ? loadLore(chatCharacter.model)
        : null;
    const loreForRequest =
      personaMode !== "role"
        ? lorePrompt
        : chatCharacter?.bound && !chatCharacter.hasModel
          ? ""
          : boundLore
            ? buildLorePrompt(boundLore)
            : lorePrompt;
    // 主对话上下文：近期窗口与早期摘要由同一份消息快照推导（不读缓存 → 刷新/重试/重发一致）。
    // 两条通道使用同一套规则（角色交替、当前问题成对保留、早期内容确定性摘要），只是预算不同。
    const fallbackContext = buildChatContext(
      allMsgs,
      CHAT_CONTEXT_BUDGET.fallback,
    );
    const agentContext = buildChatContext(allMsgs, CHAT_CONTEXT_BUDGET.native);
    const recent = fallbackContext.messages;
    const summary = fallbackContext.summary;
    const kbSaveIntent = detectKbSaveIntent(t);
    // 用户明确要求保存时，给 AI 强调务必输出 [KB-SAVE:]，并兜底指令只追加到当前用户消息
    const kbInstr = kbSaveIntent
      ? `\n\n（用户明确要求把以上内容保存到知识库。请务必输出工具指令 [KB-SAVE:简短标题]完整内容[/KB-SAVE] 来保存，标题概括主题，内容是完整要点；不要只口头答应。如果你漏发，系统会自动保存。）`
      : "";
    // 注入附件的完整内容给 AI（显示层只展示卡片，不显示大段文字；每条截断防 token 膨胀）
    const injectAttachments = (msgs: Message[]) =>
      msgs.map((m, idx) => {
        const suffix = idx === msgs.length - 1 ? kbInstr : "";
        // 历史里的 OpenUI 代码对下一轮推理无价值：压缩成一句标记，避免反复占 token
        const base =
          m.role === "assistant" ? compactGenUIForContext(m.content) : m.content;
        return m.role === "user" && m.attachments?.length
          ? {
              role: m.role,
              content:
                base +
                (base.trim()
                  ? "\n\n【附加知识条目】\n"
                  : "【附加知识条目】\n") +
                m.attachments
                  .map((a) => "- " + a.title + "：" + clamp(a.content, 800))
                  .join("\n") +
                suffix,
            }
          : { role: m.role, content: base + suffix };
      });
    // 分层记忆：只注入与当前问题相关的「用户本人陈述」的长期记忆。
    // 不再拼接「其他会话的消息摘要」——切换/新建会话必须彻底隔离上下文。
    const memorySection = buildMemorySection(
      selectRelevantMemory(t, pageId),
    );
    const memoryForPrompt = [memory, memorySection]
      .filter(Boolean)
      .join("\n\n");
    const summaryForPrompt = summary;
    logContextDiagnostic("context.build", {
      conversationId: pageId,
      sessionId: sessionIdAtSend,
      retry: !!opts?.retry,
      fallback: fallbackContext.trace,
      agent: agentContext.trace,
      pendingChoice: applicableChoice?.sourceMessageId ?? null,
      selectedOptionId: selectedChoice?.id ?? null,
    });
    // 角色交互状态层：本轮开始（清理上一轮遗留的搜索/工具任务）
    interaction.source.beginTurn({ turnId: user.turnId });
    if (!opts?.retry) writeMessages((prev) => [...prev, user]);
    setInput("");
    setKbAttachments([]);
    setLoading(true);
    // Live2D 预判：先按用户消息情绪做出反应（听到你开心/难过就相应表情）；中性时按消息类型随机回应
    if (l2dEnabled) {
      const reacted = detectEmotion(t);
      if (reacted === "neutral") {
        // 按用户消息类型多样化预判：问句→思考/惊讶，感叹→开心/惊讶，短消息→眨眼/害羞，长消息→思考
        const hasQ =
          /[?？]/.test(t) || /什么|怎么|如何|为什么|哪|谁|能不能/i.test(t);
        const hasExcl = /[!！]/.test(t) || /哈哈|哇|天哪|太/i.test(t);
        const isShort = t.length <= 5;
        const responses: Emotion[] = hasQ
          ? ["thinking", "thinking", "surprised", "thinking"]
          : hasExcl
            ? ["happy", "surprised", "happy", "wink"]
            : isShort
              ? ["wink", "shy", "surprised", "thinking"]
              : ["thinking", "thinking", "wink", "shy", "surprised", "happy"];
        applyL2dEmotion(
          responses[Math.floor(Math.random() * responses.length)],
        );
      } else {
        applyL2dEmotion(reacted);
      }
    }
    setStick(true);
    if (!hasCustom) {
      setCooldown(effCfg.cooldown || 60);
      try {
        localStorage.setItem(
          STORAGE_PREFIX + "cooldown_" + pageId,
          String(Date.now() + (effCfg.cooldown || 60) * 1000),
        );
      } catch {}
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let reply = "";
    // Token 优化：搜索模式（browseAgentOn）下不再预抓取 webSearch(t) 注入上下文——
    // 该模式下 AI 只需输出简短引导语，真实数据由 triggerBrowse → searchWithCache 生成文章承担，
    // 预抓取既重复搜索又白耗最多 6000 字符 token；改为仅在有 URL / auto 重答时按需抓取
    let web = "";
    // 浏览器浏览：消息里含 http(s) URL 时自动抓取正文注入上下文
    const urlMatch = t.match(/https?:\/\/[^\s，,。]+/);
    if (urlMatch) {
      setSearching(true);
      try {
        const pageText = await fetchWebpage(urlMatch[0]);
        if (pageText) web = "网页 " + urlMatch[0] + " 的内容：\n" + pageText;
      } catch {
      } finally {
        setSearching(false);
      }
    }
    // 前端主动分段搜索（fast/auto）：不再依赖 AI 发 [SEARCH:] 标记
    // 启发式：必须有信息检索特征（疑问/搜索动词/较长描述），避免名字/闲聊误触"混淆"
    const isInfoQuery =
      t.length >= 4 &&
      /[\u4e00-\u9fff\u3040-\u30ffa-zA-Z]{3,}/.test(t) &&
      (/[?？吗呢么怎谁哪如何为何能不能有没有什么是不是]/.test(t) ||
        /搜索|查|找|介绍|推荐|评价|对比|区别|最新|今天|现在|当前|最近|新闻|资讯|什么是|怎么|如何|为什么/.test(
          t,
        ) ||
        t.length >= 15) &&
      !/^[哈嘿嗯哦嘻呵呜哇噗喵嗷啧]{1,6}$/.test(t);
    // 已搜索到的结果（供 auto 重答复用：一次搜索、避免二次联网/清空卡片）
    // 先答后搜：预搜改为后台并行（不阻塞首字流式输出），完成后仅写 preSearched/preAnswer；
    // 结果卡不再在预搜索完成时弹出——只在 AI 发 [SEARCH:] 真正触发重答时展示，
    // 避免 AI 直接回答时残留「已获取 N 个词条」卡片却无后续重答的困惑。
    let preSearched: SearchResult[] | null = null;
    let preAnswer = "";
    let preAgentResult: SearchAgentResult | null = null;
    // 预搜索 Promise：AI 发 [SEARCH:] 时若预搜仍在进行，直接 await 复用，避免重复联网搜索
    let preSearchPromise: Promise<void> | null = null;
    // 搜索状态协调：预搜索 / auto 重答可能并行运行，用操作计数统一管理 searching/searchPlan，
    // 解决「预搜索 finally 提前清掉重答中的『正在搜索…』」的状态竞态
    let activeSearchOps = 0;
    const beginSearchOp = () => {
      activeSearchOps++;
      // 前端预搜索/搜索重答都是真实联网操作：进入 searching（taskId 与计数配对）
      interaction.machine.dispatch({
        type: "WEB_SEARCH_STARTED",
        taskId: `front-search-${activeSearchOps}`,
        toolName: "web_search",
      });
      setSearching(true);
      setSearchPlan({ stage: "thinking" });
    };
    const endSearchOp = () => {
      interaction.machine.dispatch({
        type: "WEB_SEARCH_COMPLETED",
        taskId: `front-search-${activeSearchOps}`,
        toolName: "web_search",
        ok: true,
      });
      activeSearchOps--;
      if (activeSearchOps <= 0) {
        setSearching(false);
        setSearchPlan(null);
      }
    };
    if (!browseAgentOn && !urlMatch && isInfoQuery && legacyDepth === "D2") {
      // 仅 Auto 模式做前端适当联网搜索（Fast=纯本地不做；Deep 由浏览面板搜索生成文章承担）
      preSearchPromise = (async () => {
        beginSearchOp();
        try {
          // 用 AI 从对话上下文提炼更准的关键词（快任务路由 fast 角色；失败回退原始消息）
          const derivedKw = await deriveSearchKeyword(
            routeModel(resolveModelRoles(effCfg), "fast"),
            allMsgs,
          ).catch(() => "");
          const searchQ = (derivedKw || t.trim()).slice(0, 60);
          if (!searchQ) return;
          // 高级搜索智能：意图分析 → 查询改写（official/github 等后缀）→ 结构化搜索 →
          // 低质过滤 → 权威排序 → 事实提取（runSearchAgent 引擎自适应：Tavily 直连 /
          // 免费引擎分段多引擎；空结果内部 searchAI 兜底）
          const agentResult = await runSearchAgent(searchQ, "", "auto");
          preAgentResult = agentResult;
          preAnswer = agentResult.answer ?? "";
          if (agentResult.results && agentResult.results.length > 0) {
            // 结果已含低质过滤 + 相关性排序；暂存供 auto 重答复用，结果卡统一由重答时展示
            preSearched = agentResult.results;
          }
        } catch {
          /* 搜索失败不阻塞对话 */
        } finally {
          endSearchOp();
        }
      })();
    }
    // 流式：始终只保留一条正在增长的 assistant 消息（替换上一条）
    // 性能优化：高频 chunk 经 rAF 节流合并（同一帧多次更新只渲一次；低性能设备刷写间隔更长），
    // 避免每个 chunk 都触发整树重渲染 + Markdown 高亮拖垮主线程
    const upsertAssistant = createStreamThrottle((content: string) => {
      // 正文已开始：思考状态行让位（耗时仍在轮次结束时记录）
      if (thinkRef.current.visible) {
        thinkRef.current.visible = false;
        setLiveThinking(false);
      }
      writeMessages((prev) => {
        const last = prev[prev.length - 1];
        return last && last.role === "assistant"
          ? [...prev.slice(0, -1), { ...last, content }]
          : [...prev, { role: "assistant" as const, content }];
      });
    });
    /** 正文增量：先推进交互状态（STREAM_STARTED 只发一次），再写节流后的消息内容 */
    const onStreamToken = (content: string) => {
      interaction.source.onToken();
      upsertAssistant(content);
    };
    /** 思考增量：start 缺失时由首个 thinking_delta 兜底进入思考态 */
    const onThinkingDelta = () => {
      interaction.source.onThinking();
      onThinkChunk();
    };
    // 每次发送时实时读取知识库（尊重 AI读取开关 + 附件；供主回复与 auto 重答共用）
    const kbKnowledge = (() => {
      try {
        const aiReadAll = localStorage.getItem("kimo_kb_ai_read_all") !== "0";
        const notes = aiReadAll
          ? loadKbEntries().map((e) => ({ title: e.name, content: e.content }))
          : [];
        const attachNotes = kbAttachments.map(
          (a: { title: string; content: string }) => ({
            title: a.title,
            content: a.content,
          }),
        );
        return formatKbEntriesForContext(
          aiReadAll ? [...attachNotes, ...notes] : attachNotes,
        );
      } catch {
        return "";
      }
    })();
    // 每次发送时读取当前 View 文章：token 优化——仅当用户消息与浏览文章相关时才注入整篇全文，
    // 否则只注入 AI 已记忆的简短简介（viewIntro），避免每次对话重复搬运整篇文章
    const viewArticle = (() => {
      if (!viewTopic) return "";
      try {
        const e = readSearchCache(viewTopic);
        if (!e?.article) return "";
        return viewArticleRelevant(t, viewTopic) ? clamp(e.article, 4000) : "";
      } catch {
        return "";
      }
    })();
    // View 简介（AI 记忆）：任何消息都注入，让 AI 始终记得已生成的资料（省 token）
    const viewIntroText = viewTopic ? viewIntro : "";
    // 本站操作文档：用户询问「本站怎么用/怎么操作/有哪些功能」时按需注入（省 token）
    const siteDoc = isSiteDocQuery(t) ? SITE_DOC_TEXT : "";
    // 知识融合：用户要求综合多源资料（本地知识库 + 网络结果等）时按需注入（省 token）。
    // 是否有可融合的内容源由 knowledgeFusionSection 内部自行判定（无源时输出空串、零开销）
    const knowledgeFusion = isKnowledgeFusionQuery(t);
    // Notion 工作区：配置了 Token 时，显式 Notion 查询 或 个人知识/内容类查询都融合检索注入
    // （把 Notion 当作知识库的一部分，Notion 页面已自动以卡片显示在知识库）。
    // 未配置时仅显式提 Notion 才说明未连接，其余「我的知识库」类查询正常走本地知识库、不误报
    let notion = "";
    let notionIntent = false;
    if (hasNotionCfg()) {
      if (isNotionQuery(t) || isPersonalKnowledgeQuery(t)) {
        const token = loadNotionCfg().token;
        const parts: string[] = [];
        // 配置了默认数据库且查询涉及结构化内容（任务/状态/清单等）时，自动列出最近条目
        const dbId = loadNotionDbId();
        if (dbId && /(数据库|任务|状态|清单|列表|看板|进度|事项)/.test(t)) {
          parts.push(
            await queryNotionDatabase(token, dbId, { page_size: 10 })
              .then((r) => buildNotionDbContext(r, "默认数据库"))
              .catch(() => ""),
          );
        }
        parts.push(await fetchNotionContext(t, { token }).catch(() => ""));
        notion = parts.filter(Boolean).join("\n\n").slice(0, 4000);
        notionIntent = !notion;
      }
    } else {
      notionIntent = isNotionQuery(t);
    }
    // P1 Shadow（docs/agent-modes-redesign.md §3）：只做深度判定 + 记录。
    const shadowPlan = planShadow({
      text: t,
      infoQuery: isInfoQuery,
      hasUrl: !!urlMatch,
      siteDoc: !!siteDoc,
      kbSave: !!kbSaveIntent,
      attachments: kbAttachments.length,
      notion: isNotionQuery(t) || isPersonalKnowledgeQuery(t),
      fusion: knowledgeFusion,
      followUp: /继续|接着|还有吗|再查|再搜/.test(t),
      webAllowed: true,
    });
    // P4：本轮实际深度 = 分类结果与旧设置映射的较深者（旧 deep 用户的默认下限）
    const DEPTH_RANK: Record<string, number> = { D0: 0, D1: 1, D2: 2, D3: 3 };
    const runDepth: "D0" | "D1" | "D2" | "D3" =
      DEPTH_RANK[shadowPlan.depth] >= DEPTH_RANK[legacyDepth]
        ? shadowPlan.depth
        : legacyDepth;
    const isDeepRun = runDepth === "D3";
    const isQuickRun = runDepth === "D0";
    // P2：执行策略接管预算与工具下发（kimo_orchestrator_v2="0" 时回滚到旧路径）
    const executionPolicy = isOrchestratorV2Enabled()
      ? decideTurnPolicy({
          mode: "auto",
          webEnabled: true,
          text: t,
          depth: runDepth,
          callsPerTurn: loadCallsPerTurnOverride(),
        })
      : undefined;
    // 原生工具调用通道（pi-agent-core）：默认开启，模型不支持 tools 时自动回退旧 [TAG:] 通道
    const msgIdx = opts?.retry ? history.length : sessionSnapshot.length + 1;
    // 能力缓存模块很小，但同样按需：关闭原生工具时不加载 Agent 相关 chunk
    let capability: typeof import("../lib/agent/capability") | null = null;
    if (agentNativeTools) {
      capability = await import("../lib/agent/capability").catch(() => null);
    }
    const nativeEnabled =
      !!capability &&
      capability.getToolSupport(effCfg.endpoint, effCfg.model) !== "unsupported";
    let agentUsed = false;
    /** 本轮 Agent 运行标识（写入 turn 记录，便于回溯） */
    let agentRunId = "";
    /** 本轮是否生成失败：失败消息保留在原位并展示重试入口 */
    let failed = false;
    /** 本轮是否被中断（AbortError / res.aborted）：交互状态按取消收尾 */
    let abortedRun = false;
    /** 交互状态一轮只收尾一次：中断/失败在 finally，成功在整轮结束后 */
    let interactionSettled = false;
    const settleInteraction = (
      status: "completed" | "failed" | "cancelled",
    ) => {
      if (interactionSettled) return;
      interactionSettled = true;
      if (status === "cancelled") interaction.source.cancel();
      else interaction.source.completeStream(status);
    };
    /** 失败归类（鉴权/额度/网络…）：决定错误块是否给「打开设置」入口 */
    let errorKind: ChatErrorKind | undefined;
    /** 本轮实际执行过的工具名（双通道去重依据） */
    const ranTools = new Set<string>();
    /** P1 Shadow 运行观测：只累加信号，不参与任何判定 */
    const shadowObs = { toolErrors: 0, emptyResults: 0 };
    const shadowStats = { turns: 0, toolCalls: 0, tokens: 0 };
    /** P3：本次运行实际触发的收尾阶梯（由 runner 回传） */
    let runFinalize: RunAgentResult["finalize"];
    /** 运行期上下文裁剪统计（只含计数） */
    let runContextTrace: RunAgentResult["contextTrace"] | undefined;
    /** P3：深度迁移链与最终深度 */
    let runTransitions: RunAgentResult["transitions"];
    let runFinalDepth: string | undefined;
    /** 原生通道加载后的 runner 模块（收尾阶段复用 resolveRunLimits，避免重复 import） */
    let runnerApi: typeof import("../lib/agent/piRunner") | undefined;
    try {
      beginStreaming();
      if (nativeEnabled) {
        // 首次走原生工具通道时才下载 pi-agent-core / 插件 / checkpoint
        const [runner, tools, checkpointApi] = await Promise.all([
          import("../lib/agent/piRunner"),
          import("../lib/agent/piTools"),
          import("../lib/agent/checkpoint"),
        ]);
        runnerApi = runner;
        // 原生工具通道：完整历史交给 pi-agent-core，由 contextMode 按预算兜底裁剪；
        // 这里已按 native 预算做过「窗口 + 早期摘要」，超长会话不会静默丢掉早期内容。
        const injected = injectAttachments(agentContext.messages);
        const historyMsgs = injected.slice(0, -1).map((m) => ({
          role: m.role,
          content: m.content,
        }));
        const userText = injected[injected.length - 1]?.content || t;
        const agentSystem = assembleSystem({
          knowledge: kbKnowledge,
          memory: memoryForPrompt,
          personaKnowledge,
          summary: agentContext.summary,
          web,
          viewArticle,
          viewIntro: viewIntroText,
          siteDoc,
          knowledgeFusion,
          notion,
          notionIntent,
          lorePrompt: loreForRequest,
          systemPrompt: effCfg.systemPrompt,
          pureRole: personaMode === "role",
          webTools: true,
          browseMode: browseAgentOn,
          autoMode: !isDeepRun,
          fastMode: isQuickRun,
          l2dEnabled,
          ttsMode: ttsOn && (ttsSource === "backend" || !!loadTtsAudioUrl()),
          live2dChat: live2dImmersive,
          agentNative: true,
          artifactsBrief: formatArtifactsBrief(listArtifacts(pageId, activeId)),
          characterId: chatCharacter?.characterId,
          characterName: chatCharacter?.name,
          characterVersion: chatCharacter?.personaVersion,
        });
        // Agent 与 Chat 共用同一份交互状态说明（如「用户选择了 D」），避免工具通道丢失该事实
        // 上一轮 Agent 若被中断/失败，checkpoint 里的已执行步骤会作为恢复说明注入，
        // 避免重复执行已成功的不可逆写操作。
        const priorCheckpoint =
          checkpointApi.markStaleAsInterrupted(activeId) || checkpointApi.loadCheckpoint(activeId);
        const resumeNote = checkpointApi.buildResumeNote(priorCheckpoint);
        const checkpoint = checkpointApi.startCheckpoint({
          conversationId: pageId,
          sessionId: activeId,
          goal: t,
          turnId: turn.turnId,
        });
        const agentSystemWithTurn = [agentSystem, choiceNote, resumeNote]
          .filter(Boolean)
          .join("\n\n");
        const res = await runner.runAgentTurn({
          cfg: effCfg,
          systemPrompt: agentSystemWithTurn,
          history: historyMsgs,
          userText,
          signal: ctrl.signal,
          policy: executionPolicy,
          onUsage: setAgentUsage,
          toolContext: {
            pageId,
            sessionId: activeId,
            policy: executionPolicy?.tools,
            notionToken: hasNotionCfg() ? loadNotionCfg().token : undefined,
            notionDbId: loadNotionDbId() || undefined,
            openPanel: (tab, artifactId, force) => {
              // 知识库/设置已从右侧面板移到侧边栏独立页面
              if (tab === "settings") {
                setMainView("settings");
                setAgentOpen(false);
                return;
              }
              if (tab === "kb" || tab === "edit") {
                setKbPaneTab(tab === "edit" ? "edit" : "kb");
                setMainView("kb");
                setAgentOpen(false);
                return;
              }
              setAgentTab(tab);
              if (artifactId) setActiveArtifactId(artifactId);
              if (force || window.innerWidth >= 1024) {
                setAgentOpen(true);
                setAgentEditContent(undefined);
              }
            },
            onArtifactRemoved: deleteArtifact,
            /** 课件/出题在工具内部后台生成，与聊天共用当前模型配置 */
            generate: (system, user, opts) =>
              completeText(effCfgRef.current, system, user, opts),
          },
          onToken: onStreamToken,
          onThinking: onThinkingDelta,
          // pi 生命周期：不用等首个正文/思考增量，开始即进入对应状态
          onAgentStart: () => interaction.source.onAgentStart(),
          onTurnStart: () => interaction.source.onTurnStart(),
          onAssistantMessageStart: () => interaction.source.onAssistantMessageStart(),
          onThinkingStart: () => interaction.source.onThinkingStart(),
          onStreamStart: () => interaction.source.onStreamStart(),
          onToolStart: (info) => {
            interaction.source.onToolStart({
              toolCallId: info.toolCallId,
              toolName: info.toolName,
            });
            ranTools.add(info.toolName);
            const ui = tools.toolUi(info.toolName);
            const a = (info.args || {}) as {
              query?: string;
              topic?: string;
              title?: string;
              keyword?: string;
              url?: string;
              commands?: string;
            };
            const detail = String(
              a.query ||
                a.topic ||
                a.title ||
                a.keyword ||
                a.url ||
                a.commands ||
                "",
            ).slice(0, 60);
            setToolCalls((prev) => [
              ...prev,
              {
                msgIdx,
                type: ui.type,
                detail,
                tab: ui.tab,
                query: a.query || a.topic,
                pending: true,
                sessionId: activeId,
                toolCallId: info.toolCallId,
              },
            ]);
            // 学习类工具：卡片先以「生成中」出现，结束后原地填充
            const pendingCard = pendingCardForTool(info.toolName, info.args);
            if (pendingCard) pushStudyCard(pendingCard);
            // 角色反馈：正在调用工具（思考态），回复结束会按最终内容重新表情
            if (l2dEnabled) applyL2dEmotion("thinking");
          },
          onToolEnd: (info) => {
            interaction.source.onToolEnd({
              toolCallId: info.toolCallId,
              toolName: info.toolName,
              isError: !!info.isError,
            });
            // P1 Shadow：只采集「连续失败 / 空结果」信号，不影响工具处理
            if (info.isError) shadowObs.toolErrors += 1;
            else shadowObs.toolErrors = 0;
            if (looksEmptyResult(info.result)) shadowObs.emptyResults += 1;
            // checkpoint 只记录工具名与成败，不落参数，避免敏感内容持久化
            checkpointApi.recordCheckpointStep(activeId, {
              toolName: info.toolName,
              isError: !!info.isError,
              durationMs: info.durationMs,
              summary: info.isError ? "执行失败" : "执行完成",
            });
            setToolCalls((prev) =>
              prev.map((tc) =>
                tc.toolCallId === info.toolCallId
                  ? { ...tc, pending: false }
                  : tc,
              ),
            );
            // Live2D 订阅统一的工具事件：失败时做一次异常反馈，成功不打断当前表演
            if (info.isError && l2dEnabled) applyL2dEmotion("sad");
            if (!isStudyCardTool(info.toolName)) return;
            if (info.isError) {
              settleStudyCard(null, errorFromToolResult(info.result));
              return;
            }
            const cardRef = cardFromToolResult(info.result);
            settleStudyCard(cardRef, cardRef ? undefined : "没有生成内容");
          },
          onArtifact: (artifact) => {
            refreshArtifacts();
            setActiveArtifactId(artifact.id);
            // 工具卡 → 结果卡：把产物挂到本轮最近一张尚未关联产物的工具卡上
            setToolCalls((prev) => {
              let hit = -1;
              for (let i = prev.length - 1; i >= 0; i--) {
                if (prev[i].msgIdx === msgIdx && !prev[i].artifactId) {
                  hit = i;
                  break;
                }
              }
              if (hit < 0) return prev;
              return prev.map((tc, i) =>
                i === hit
                  ? {
                      ...tc,
                      pending: false,
                      artifactId: artifact.id,
                      artifactKind: artifact.kind,
                      artifactTitle: artifact.title,
                      chars: artifact.content.length,
                      sourceCount: artifact.sources?.length || 0,
                    }
                  : tc,
              );
            });
          },
        });
        agentRunId = checkpoint.runId;
        // P1 Shadow：汇总本轮真实消耗（仅记录，不参与判定）
        shadowStats.turns = res.turns;
        shadowStats.toolCalls = res.toolCalls;
        shadowStats.tokens = res.usage.totalTokens;
        runFinalize = res.finalize;
        runTransitions = res.transitions;
        runFinalDepth = res.depth;
        runContextTrace = res.contextTrace;
        // 记录运行结果；模型不支持 tools 时本轮回退旧通道，交由后续逻辑收尾
        if (!res.toolsUnsupported) {
          checkpointApi.finishCheckpoint(
            activeId,
            res.aborted
              ? "interrupted"
              : res.errorMessage
                ? "failed"
                : "completed",
            res.content,
          );
        }
        if (res.toolsUnsupported) {
          // 记住该 endpoint+model 不支持原生 tools，下一轮直接走旧通道
          capability?.markToolSupport(effCfg.endpoint, effCfg.model, "unsupported");
        } else if (res.aborted) {
          abortedRun = true;
          return;
        } else if (res.content) {
          reply = res.content;
          agentUsed = true;
        } else if (res.errorMessage) {
          const blocked = isContentBlocked(new Error(res.errorMessage));
          failed = !blocked;
          const info = describeChatError(new Error(res.errorMessage));
          errorKind = info.kind;
          reply = blocked
            ? "这个话题涉及敏感或违规内容，我这边不太方便搜索和展示，咱们换个话题聊聊吧。"
            : info.title;
          agentUsed = true;
        }
      }
      if (!agentUsed) {
        const result = await streamChat(
          effCfg,
          injectAttachments(recent),
          onStreamToken,
          ctrl.signal,
          summaryForPrompt,
          kbKnowledge,
          memoryForPrompt,
          web,
          true,
          browseAgentOn,
          viewArticle,
          viewIntroText,
          personaKnowledge,
          !isDeepRun,
          isQuickRun,
          loreForRequest,
          personaMode === "role",
          l2dEnabled,
          ttsOn && (ttsSource === "backend" || !!loadTtsAudioUrl()),
          siteDoc,
          knowledgeFusion,
          notion,
          notionIntent,
          choiceNote,
          onThinkingDelta,
          chatCharacter
            ? {
                id: chatCharacter.characterId,
                name: chatCharacter.name,
                version: chatCharacter.personaVersion,
              }
            : undefined,
          live2dImmersive,
        );
        reply = result.content;
      }
    } catch (e: unknown) {
      if ((e as Error).name === "AbortError") {
        abortedRun = true;
        resetThinking();
        return;
      }
      // 失败时角色先做一次失落的真实反馈（不打断错误文案展示）
      if (l2dEnabled) applyL2dEmotion("sad");
      // 违规/敏感内容被模型或网关拒绝（400/403 内容策略）→ 友好兜底，不显示"错误：…"红字
      if (isContentBlocked(e)) {
        reply =
          "这个话题涉及敏感或违规内容，我这边不太方便搜索和展示，咱们换个话题聊聊吧。";
      } else {
        failed = true;
        // 技术原文（网关 JSON / request_id）只进控制台，不给用户看
        const info = describeChatError(e);
        errorKind = info.kind;
        console.error("[chat] 生成失败", e);
        reply = info.title;
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      // 释放并发闸门：只释放本轮自己持有的锁，避免误清后续请求
      if (sendLockRef.current?.id === sendLockId) sendLockRef.current = null;
      // 角色工具可能在本轮切换了会话角色：把界面同步到会话绑定，
      // 保证下一轮「界面角色 = 会话绑定 = 发给模型的设定」；失败则保持当前显示。
      if (l2dEnabled && personaMode === "role") {
        const bound = resolveChatCharacter(sessionIdAtSend, currentModel);
        if (
          bound?.bound &&
          bound.model &&
          bound.model !== getState().modelName
        ) {
          loadModel(bound.model).catch(() => {});
        }
      }
      endStreaming();
      setLoading(false);
      // 中断/失败立即收尾胶囊；成功在整轮结束（含搜索重答）后统一收尾
      if (abortedRun) settleInteraction("cancelled");
      else if (failed) settleInteraction("failed");
    }
    // Live2D 化身：AI 控制表情（[表情:xxx] 标签优先；无标签则按回复的表演提示推断）
    // 标签一律从显示文本剥离（含方括号/中文括号），Live2D 关闭时也隐藏，避免露出明文
    const tagEmotion = l2dEnabled ? parseEmotionTag(reply) : null;
    // AI 动作指令（[PARAM:…]/[MOTION:…]/[EXPRESSION:…]）：在剥离前用原始回复执行，
    // 让角色实时表演参数级动作（精细控制，超出 9 种情绪标签的表达范围）
    if (l2dEnabled) applyActionCommands(reply);
    const cleanReply = stripEmotionTag(reply);
    if (l2dEnabled) {
      applyL2dEmotion(tagEmotion || detectReplyEmotion(cleanReply));
    }
    reply = cleanReply;
    // 展示文本（去掉 OpenUI 代码块）：朗读 / 记忆学习 / 选项解析只使用自然语言部分
    const replyText = stripGenUIBlocks(reply);
    // 先让节流器把 latest 固化为最终文本（防止残留帧写入半截内容），
    // 再统一补写失败标记，确保错误状态与最终文本一致。
    upsertAssistant(reply);
    const assistantMessageId = newId("msg");
    // 思考只记耗时到「展示缓存」（按消息 id 索引），原文不进消息结构/上下文/存储，
    // 结束后状态行显示「已思考 N 秒」。
    if (thinkRef.current.active && thinkRef.current.start) {
      saveThinkingMs(assistantMessageId, Date.now() - thinkRef.current.start);
    }
    resetThinking();
    const assistantTurnId = previousUser?.turnId || turn.turnId;
    writeMessages((prev) => {
      const last = prev[prev.length - 1];
      const patch = failed
        ? { error: true as const, errorKind }
        : { error: undefined, errorKind: undefined };
      return last && last.role === "assistant"
        ? [
            ...prev.slice(0, -1),
            {
              ...last,
              id: assistantMessageId,
              turnId: assistantTurnId,
              content: reply,
              ...patch,
            },
          ]
        : [
            ...prev,
            {
              role: "assistant" as const,
              id: assistantMessageId,
              turnId: assistantTurnId,
              content: reply,
              ...patch,
            },
          ];
    });
    // 会话导图：本轮成功收尾后按当前会话增量更新（中断/失败不写）。
    // 全流程在 syncTurnToMindmap 内部 try/catch，任何异常只影响导图状态，不影响聊天回复。
    if (!failed && !abortedRun && reply.trim()) {
      try {
        syncTurnToMindmap(pageId, {
          sessionId: sessionIdAtSend,
          sessionTitle:
            sessionsRef.current.find((s) => s.id === sessionIdAtSend)?.title || "",
          userText: t,
          userMessageId,
          assistantText: reply,
          assistantMessageId,
          turnId: assistantTurnId,
        });
      } catch {
        /* 导图更新失败不影响对话 */
      }
    }
    // P1 Shadow：汇总本次运行的判定建议（只落 trace 与 DEV 日志，不改变行为）
    const shadowTrace = completeShadow(shadowPlan, {
      turns: shadowStats.turns,
      toolCalls: shadowStats.toolCalls,
      tokens: shadowStats.tokens,
      toolErrors: shadowObs.toolErrors,
      emptyResults: shadowObs.emptyResults,
      answerText: reply,
    });
    if (import.meta.env.DEV) console.debug("[shadow]", shadowTrace);
    // P3：把本次实际生效的预算与收尾原因一并落盘（回滚时 executionPolicy 为 undefined）
    // 原生通道已加载 runner 时直接复用；[TAG:] 回退路径下才按需拉取（仅此处需要该纯函数）
    const policyLimits = executionPolicy
      ? (runnerApi ?? (await import("../lib/agent/piRunner"))).resolveRunLimits({
          policy: executionPolicy,
        })
      : undefined;
    // 轮次收尾：把助手消息、Agent runId 与上下文 trace 落盘，供刷新/重试后追溯
    completeTurn(turn, {
      assistantMessageId,
      runId: agentRunId || undefined,
      failed,
      contextTrace: {
        ...fallbackContext.trace,
        agentKept: agentContext.trace.kept,
        agentDropped: agentContext.trace.dropped,
        agentSummaryChars: agentContext.trace.summaryChars,
        agentTruncated: agentContext.trace.truncated,
        runRequests: runContextTrace?.requests ?? 0,
        runTrims: runContextTrace?.trims ?? 0,
        runDroppedMessages: runContextTrace?.droppedMessages ?? 0,
        runDroppedChars: runContextTrace?.droppedChars ?? 0,
        ...toContextTrace(shadowTrace),
        ...toPolicyTrace({
          policy: executionPolicy,
          limits: policyLimits,
          finalize: runFinalize,
          tokens: shadowStats.tokens,
          finalDepth: runFinalDepth,
          transitions: formatTransitions(runTransitions ?? []),
        }),
        selectedOptionId: selectedChoice?.id ?? null,
        pendingChoice: applicableChoice?.sourceMessageId ?? null,
      },
    });
    // 维护结构化交互状态：本轮回复若给出 A/B/… 选项则记录待选项，否则清理旧状态。
    // 失败回复不改变交互状态，避免错误信息覆盖真实待选项。
    if (!failed) {
      const nextOptions = parseChoicesFromText(replyText);
      if (nextOptions.length >= 2) {
        savePendingChoice(pageId, {
          conversationId: pageId,
          sourceMessageId: contentFingerprint(reply),
          sourceSnippet: reply.slice(-400),
          options: nextOptions,
          createdAt: Date.now(),
          status: "pending",
          selectedOptionId: null,
        });
      } else {
        clearPendingChoice(pageId);
      }
    }

    // 回复完成后立即后台预合成 TTS（fire-and-forget 写缓存）：自动朗读/手动点朗读时
    // getTtsAudio 命中 in-flight 去重或缓存 → 几乎立即返回，口型从点击那一刻就动
    if (ttsOn && (ttsSource === "backend" || !!loadTtsAudioUrl())) {
      const clean = cleanTtsText(replyText);
      if (clean) {
        getTtsAudio({
          text: clean,
          voice: ttsVoice,
          source: ttsSource,
          thirdPartyUrl: loadTtsAudioUrl(),
        }).catch(() => {});
      }
    }

    // 开启朗读模式（TTS）时：回复完成后自动朗读（像人一样说话）。
    // 复用 playTTS：内部清洗文本、用「原始 reply」触发 Live2D 表演（含 [PARAM:]/[LOOK:] 等指令）、
    // 走 TTS 缓存合成（首次合成并写缓存，二次秒播）并播放驱动口型。
    if (ttsOn && (ttsSource === "backend" || !!loadTtsAudioUrl())) {
      // AI 回复在消息列表中的索引（messages 为发送前快照，assistant 回复在末尾 +1）
      const autoIdx = messages.length + 1;
      playTTS(replyText, autoIdx);
    }

    // AI→Agent 工具调用：解析 [BROWSE:url] / [SEARCH:query] / [EDIT:content] / [VIEW:文章] / [KB:指令]
    const browseCmd = reply.match(/\[BROWSE:\s*(https?:\/\/[^\s\]]+)\s*\]/);
    const searchCmdClosed = reply.match(/\[SEARCH:\s*([^\]]+)\s*\]/);
    // 兼容 AI 漏写闭合 ] 的 [SEARCH:（深思考模型偶发截断在 '[' 或未闭合）→ 提取已有关键词
    const searchCmdOpen =
      !searchCmdClosed && reply.includes("[SEARCH:")
        ? reply.match(/\[SEARCH:\s*([^\n\]]*)/)
        : null;
    const searchCmd = searchCmdClosed || searchCmdOpen;
    // EDIT 内容可能较长且 AI 偶尔不写闭合 ]，兼容未闭合到末尾的情况
    const editClosed = reply.match(/\[EDIT:\s*([\s\S]*?)\s*\]/);
    const editOpen =
      !editClosed && reply.includes("[EDIT:")
        ? reply.match(/\[EDIT:\s*([\s\S]*)/)
        : null;
    const editCmd = editClosed || editOpen;
    // VIEW 更新：AI 基于当前浏览文章输出优化后的完整文章
    const viewClosed = reply.match(/\[VIEW:\s*([\s\S]*?)\s*\]/);
    const viewOpen =
      !viewClosed && reply.includes("[VIEW:")
        ? reply.match(/\[VIEW:\s*([\s\S]*)/)
        : null;
    const viewCmd = viewClosed || viewOpen;
    const kbCmd = reply.match(/\[(?:KB|OPEN_KB|知识库)(?::\s*([^\]]+))?\]/);
    const kbSaveCmd = parseKbTool(reply);
    // 双通道去重：原生通道已用工具完成的事，不再重复执行同名 [TAG:]
    const { createTagGate } = await import("../lib/agent/tagBridge");
    const tagGate = createTagGate({ agentUsed, ranTools });
    // 工具卡/内嵌浏览挂到 AI 消息底部（msgIdx 已在发送前算好：用户消息在 messages.length，AI 回复在 +1）
    // 电脑端工具触发后自动打开 Agent 面板；手机端仅展示小卡片，用户点击卡片才打开
    const autoOpenAgent = () => {
      if (window.innerWidth >= 1024) setAgentOpen(true);
    };
    // 浏览 Agent 接管：让对话回复自然——AI 已给简短回复则保留；长篇则取其开头自然引语
    const setBrowseNote = (q: string) => {
      writeMessages((prev) => {
        let lastAsstIdx = -1;
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i].role === "assistant") {
            lastAsstIdx = i;
            break;
          }
        }
        if (lastAsstIdx < 0) return prev;
        const c = (prev[lastAsstIdx].content || "").trim();
        // 已给出简短自然的回复（≤200 字，如“好的，我去搜一下”）→ 保留，不替换
        if (c.length <= 200) return prev;
        // 长篇全问答 → 取其第一句自然引语作为简短回复，其余交给浏览文章
        const firstLine =
          c
            .split("\n")
            .map((s) => s.trim())
            .filter((s) => s && !/^[#>-]/.test(s))[0] || "";
        let short = "";
        if (firstLine) {
          const sent = firstLine.slice(0, 100);
          if (sent.length >= 6) short = sent;
        }
        if (!short)
          short = `好的，已为你联网搜索「${q}」，正在生成综合文章，结果请看浏览面板。`;
        return prev.map((m, i) =>
          i === lastAsstIdx ? { ...m, content: short } : m,
        );
      });
    };
    // 统一浏览触发：桌面自动弹面板、手机仅出卡片；后台生成文章（写缓存）供点卡片即看
    const triggerBrowse = (
      q: string,
      label: string,
      opts?: { keepReply?: boolean },
    ) => {
      // 防线（关键）：仅 Deep 模式可触发 view 生成/打开面板；
      // auto/fast 一律直接忽略——即使未来新增任何误调路径也绝不自动打开 view
      if (!isDeepRun) return;
      setAgentTab("artifacts");
      setAgentInitUrl(q);
      autoOpenAgent();
      if (!opts?.keepReply) setBrowseNote(q.slice(0, 60));
      setToolCalls((prev) => [
        ...prev,
        {
          msgIdx,
          type: label,
          detail: q.slice(0, 60),
          tab: "artifacts",
          query: q,
          pending: true,
          sessionId: activeId,
        },
      ]);
      // 来源数/正文长度按速度与深度调整：Fast 精简、deep 加量
      const srcs = isQuickRun ? 3 : isDeepRun ? 7 : 5;
      const chars = isQuickRun ? 1400 : isDeepRun ? 2600 : 2200;
      searchWithCache(q, { maxSources: srcs, perSourceChars: chars })
        .then((r) => {
          // 生成成功：记录当前 View 文章话题，供 AI 读取 / 对话续优化
          if (r && r.article) {
            changeViewTopic(q);
            // 产物与 View 合并：文章同时作为本会话的一项 article 产物
            const art = upsertArtifact(pageId, {
              sessionId: activeId,
              kind: "article",
              title: q,
              topic: q,
              content: r.article,
              msgIdx,
              sources: (r.sources || [])
                .filter((s) => !!s.url)
                .slice(0, 8)
                .map((s) => ({ title: s.title || s.url, url: s.url })),
            });
            refreshArtifacts();
            setActiveArtifactId(art.id);
            // 工具卡升级为结果卡：回填产物 id/字数/来源数，卡片可直接打开产物
            setToolCalls((prev) =>
              prev.map((tc) =>
                tc.msgIdx === msgIdx && tc.query === q
                  ? {
                      ...tc,
                      pending: false,
                      artifactId: art.id,
                      artifactKind: "article" as const,
                      artifactTitle: art.title,
                      chars: r.article.length,
                      sourceCount: art.sources?.length || 0,
                    }
                  : tc,
              ),
            );
            // View 生成完整后：AI 以角色人格提炼简短介绍 → 直接以角色口吻追加到对话（不套模板）
            // + 存入记忆（后续对话引用省 token）
            if (r.article.trim()) {
              const persona =
                loreForRequest || effCfgRef.current.systemPrompt || "";
              deriveViewIntro(effCfgRef.current, q, r.article, persona)
                .then((intro) => {
                  if (!intro) return;
                  saveViewIntro(activeId, q, intro);
                  setViewIntro(intro);
                  // 简介就是角色本人的话，直接作为一条 assistant 消息追加
                  writeMessages((prev) => [
                    ...prev,
                    { role: "assistant" as const, content: intro },
                  ]);
                })
                .catch(() => {});
            }
          }
          return null;
        })
        .catch(() => null)
        .then(() => {
          setToolCalls((prev) =>
            prev.map((tc) => (tc.query === q ? { ...tc, pending: false } : tc)),
          );
        });
    };
    // AUTO 模式：AI 发出 [SEARCH:q] → 联网搜索后用结果重新回答，给出准确答案
    const autoSearchAndReanswer = async (sq: string): Promise<string> => {
      let newReply = reply;
      beginSearchOp();
      try {
        let results: SearchResult[] | null = null;
        let answer = "";
        let agentResult = preAgentResult;
        if (preSearched && preSearched.length > 0) {
          // 一次搜索 + 复用：本消息已在前端后台搜到结果，直接基于已有资料重答——
          // 不再二次联网（避免"清空重新搜一遍"）
          results = preSearched;
          answer = preAnswer;
        } else if (preSearchPromise) {
          // 预搜索仍在进行（尚未写回 preSearched）：等待其完成再复用，避免重复联网搜索
          await preSearchPromise;
          if (preSearched && preSearched.length > 0) {
            results = preSearched;
            answer = preAnswer;
            agentResult = preAgentResult;
          }
        }
        if (!results) {
          // 预搜索未触发（非信息查询）或未拿到结果 → 高级搜索智能兜底重搜
          agentResult = await runSearchAgent(sq, "", "auto").catch(() => null);
          if (agentResult && agentResult.results.length > 0) {
            results = agentResult.results;
            answer = agentResult.answer ?? "";
          }
          // 引擎全空时 AI 兜底：保证搜索后必有结果卡 + 重答（不出现"搜索了却没结果"）
          if (!results || !results.length) {
            results = await searchAI(sq, 6).catch(() => []);
            agentResult = null;
          }
        }
        const hasResults = !!(results && results.length);
        const searchErr = hasResults ? "" : getLastSearchError();
        const webBlock = hasResults
          ? "今天是 " +
            todayStr() +
            (answer
              ? "。以下是 DeepSeek 搜索的官方摘要（基于实时检索）：\n" +
                answer +
                "\n\n以及以下网络搜索结果，请基于它们回答，引用具体数据/来源：\n"
              : "。以下是来自网络的最新搜索结果，请基于它们回答，引用具体数据/来源：\n") +
            (agentResult && agentResult.results.length
              ? formatSearchContext(agentResult)
              : results!
                  .map(
                    (r, i) =>
                      `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.description || ""}`,
                  )
                  .join("\n\n"))
          : // 搜索仍无结果也要保证「有后文」：注入空结果说明，让 AI 基于既有知识诚实回答
            "今天是 " +
            todayStr() +
            "。本次网络搜索未能获取到可用的相关结果" +
            (searchErr ? `（原因：${searchErr}）` : "") +
            "。请基于你已有的知识回答用户的问题，并在结尾如实告知用户「未能搜索到相关网络资料，以上回答基于既有知识」" +
            (searchErr.includes("Key") || searchErr.includes("余额")
              ? "，并提示用户检查设置 → 模型 API 中的 DeepSeek Key"
              : "") +
            "。";
        if (webBlock) {
          // 折叠结果卡：只在真正基于搜索结果重答时展示（含复用预搜结果的情况），
          // 覆盖上一轮残留卡片，避免「搜到资料却无后续回答」的残留
          if (hasResults) {
            const filtered = filterSensitiveResults(results!);
            setDialogResults(
              filtered.map((r) => ({
                title: r.title,
                url: r.url,
                source: r.source,
              })),
            );
            // 搜索结果只留在对话内（不再每次搜索都新建产物，避免产物面板被刷屏）
          } else {
            // 无结果：不保留上一轮残留卡片
            setDialogResults([]);
          }
          beginStreaming();
          try {
            const result = await streamChat(
              effCfg,
              injectAttachments(recent),
              onStreamToken,
              ctrl.signal,
              summary,
              kbKnowledge,
              memory,
              webBlock,
              true,
              false,
              viewArticle,
              viewIntroText,
              personaKnowledge,
              !isDeepRun,
              false,
              loreForRequest,
              personaMode === "role",
              l2dEnabled,
              ttsOn && (ttsSource === "backend" || !!loadTtsAudioUrl()),
              siteDoc,
              knowledgeFusion,
              notion,
              notionIntent,
              choiceNote,
              undefined,
              chatCharacter
                ? {
                    id: chatCharacter.characterId,
                    name: chatCharacter.name,
                    version: chatCharacter.personaVersion,
                  }
                : undefined,
              live2dImmersive,
            );
            newReply = result.content;
            upsertAssistant(newReply);
            // 重答完成后预合成 TTS（后台缓存，配合 playTTS 秒播）
            if (
              newReply &&
              ttsOn &&
              (ttsSource === "backend" || !!loadTtsAudioUrl())
            ) {
              const clean2 = cleanTtsText(newReply);
              if (clean2) {
                getTtsAudio({
                  text: clean2,
                  voice: ttsVoice,
                  source: ttsSource,
                  thirdPartyUrl: loadTtsAudioUrl(),
                }).catch(() => {});
              }
            }
            // 搜索重答完成：TTS 开启时自动朗读重答（替换主回复朗读，同一消息位置）
            if (
              newReply &&
              ttsOn &&
              (ttsSource === "backend" || !!loadTtsAudioUrl())
            ) {
              playTTS(newReply, messages.length + 1);
            }
          } finally {
            endStreaming();
          }
        }
      } catch {
        /* 重答失败：保留原回复 */
      } finally {
        endSearchOp();
      }
      return newReply;
    };

    if (viewCmd && tagGate.view) {
      const vc = (viewCmd[1] || "").trim();
      // 判断是「更新当前浏览文章」（有浏览文章且内容为完整长文）还是「请求生成新文章」
      const looksLikeArticle = vc.length > 80 || vc.includes("\n\n");
      if (isDeepRun && viewTopic && looksLikeArticle) {
        // AI 基于当前浏览文章输出优化后的完整文章 → 更新 View 面板（写缓存 + 重触发浏览；仅 Deep 模式可调用 View，auto/fast 不碰）
        if (vc) {
          writeSearchCache(viewTopic, { article: vc });
          // 同步更新对应产物（同 topic 命中即覆盖，不会新建重复项）
          const art = upsertArtifact(pageId, {
            sessionId: activeId,
            kind: "article",
            title: viewTopic,
            topic: viewTopic,
            content: vc,
            msgIdx,
          });
          refreshArtifacts();
          setActiveArtifactId(art.id);
          setAgentTab("artifacts");
          setAgentInitUrl(viewTopic);
          setAgentEditContent(undefined);
          setAgentSearchNonce((n) => n + 1);
          autoOpenAgent();
          setToolCalls((prev) => [
            ...prev,
            {
              msgIdx,
              type: "优化文章",
              detail: viewTopic.slice(0, 60),
              tab: "artifacts",
              query: viewTopic,
              sessionId: activeId,
            },
          ]);
        }
      } else if (isDeepRun && vc) {
        // Deep：仅此模式可调用 View 页面生成完整文章（兜底，AI 通常走 [SEARCH:] 生成文章）
        const sq = vc.slice(0, 60);
        if (sq) triggerBrowse(sq, "Search");
      } else if (!isDeepRun && vc) {
        // Auto：彻底禁止 AI 调用 View 生成详细文章（慢、质量差）——[VIEW:] 一律作为普通文本
        // 回复展示（不写缓存、不开面板、不二次搜索）。完整文章生成仅限 Deep 模式。
        writeMessages((prev) => {
          for (let i = prev.length - 1; i >= 0; i--) {
            if (prev[i].role === "assistant") {
              return prev.map((m, j) => (j === i ? { ...m, content: vc } : m));
            }
          }
          return prev;
        });
        reply = vc;
      }
      // Fast：忽略 [VIEW:]（纯本地快速，不联网不生成文章）
    } else if (kbSaveCmd?.mode === "delete" && tagGate.kbDelete) {
      // 知识库删除：按标题删除条目（自动同步删除对应的 Notion 页面）
      const kEntries = loadKbEntries();
      const target = kEntries.find(
        (e) =>
          e.name.trim().toLowerCase() === kbSaveCmd.title.trim().toLowerCase(),
      );
      if (target) {
        await deleteKbEntrySmart({ id: target.id, mode: kbStoreMode });
        const confirm = `\n\n（已从知识库删除「${target.name}」${target.notionId ? "，并同步删除对应的 Notion 页面" : ""}）`;
        updateActive((prev) => {
          for (let i = prev.length - 1; i >= 0; i--) {
            if (prev[i].role === "assistant") {
              return prev.map((m, j) =>
                j === i ? { ...m, content: m.content + confirm } : m,
              );
            }
          }
          return prev;
        });
        reply += confirm;
        setToolCalls((prev) => [
          ...prev,
          {
            msgIdx,
            type: "删除知识库",
            detail: target.name.slice(0, 60),
            tab: "kb",
            sessionId: activeId,
          },
        ]);
      }
    } else if (kbSaveCmd && tagGate.kb) {
      // 知识库保存：本机 always + 按「知识库保存」目标（auto/本地/Notion）入队后台同步 Notion
      const res = await saveKbEntrySmart({
        title: kbSaveCmd.title,
        content: kbSaveCmd.content,
        mode: kbStoreMode,
      });
      const entry = res.entry;
      setAgentKbOpen({ nonce: Date.now(), entry });
      setKbPaneTab("edit");
      setMainView("kb");
      setAgentOpen(false);
      setAgentInitUrl(undefined);
      setAgentEditContent(kbSaveCmd.content);
      if (res.error) toast(res.error);
      upsertArtifact(pageId, {
        sessionId: activeId,
        kind: "kb",
        title: kbSaveCmd.title,
        content: kbSaveCmd.content,
        msgIdx,
      });
      refreshArtifacts();
      setToolCalls((prev) => [
        ...prev,
        {
          msgIdx,
          type: kbSaveCmd.mode === "edit" ? "编辑知识库" : "保存知识库",
          detail: kbSaveCmd.title.slice(0, 60),
          tab: "edit",
          sessionId: activeId,
        },
      ]);
    } else if (kbSaveIntent && !agentUsed) {
      // AI 漏发 [KB-SAVE:] 但用户明确要求保存 → 前端兜底直接保存，并让 AI 回复补充确认
      const res = await saveKbEntrySmart({
        title: kbSaveIntent.title,
        content: kbSaveIntent.content,
        mode: kbStoreMode,
      });
      const entry = res.entry;
      setAgentKbOpen({ nonce: Date.now(), entry });
      setKbPaneTab("edit");
      setMainView("kb");
      setAgentOpen(false);
      setAgentInitUrl(undefined);
      setAgentEditContent(kbSaveIntent.content);
      if (res.error) toast(res.error);
      setToolCalls((prev) => [
        ...prev,
        {
          msgIdx,
          type: "保存知识库",
          detail: kbSaveIntent.title.slice(0, 60),
          tab: "edit",
          sessionId: activeId,
        },
      ]);
      // 在 AI 回复末尾补一句已保存确认（用户能明确知道存进去了）
      const confirm = `\n\n（已自动保存到知识库「${kbSaveIntent.title}」，可在 Agent 面板「知识库」查看）`;
      writeMessages((prev) => {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i].role === "assistant") {
            return prev.map((m, j) =>
              j === i ? { ...m, content: m.content + confirm } : m,
            );
          }
        }
        return prev;
      });
      reply += confirm;
    } else if (browseCmd && isDeepRun && tagGate.browse) {
      // Deep：仅此模式可调用 View 页面（[BROWSE:url] 抓取并生成文章）；Auto/Fast 中用户粘贴 URL 已由顶部 urlMatch 自动抓取注入上下文
      setAgentEditContent(undefined);
      triggerBrowse(browseCmd[1], "Search", { keepReply: true });
    } else if (
      tagGate.search &&
      (searchCmd ||
        // 兜底：AI 回复被截断在 '['（本应是 [SEARCH:...]）→ 视为搜索意图，用原查询重答
        (!isDeepRun && isInfoQuery && /[\[【]\s*$/.test(reply)))
    ) {
      const sq = (searchCmd ? searchCmd[1] : "").trim() || t.trim();
      if (browseAgentOn) {
        // Deep 搜索模式开启时自动生成文章：桌面自动开面板，手机只出卡片（生成中→可点）
        if (sq) triggerBrowse(sq, "Search");
      } else if (!isDeepRun && sq) {
        // AUTO：AI 认为缺少数据 → 联网搜索重答（结果只以对话文字展示，不产生 view 卡片）
        reply = await autoSearchAndReanswer(sq);
      }
      // Fast：webTools 已关闭，[SEARCH:] 不生效（忽略，不联网）
      setAgentEditContent(undefined);
    } else if (editCmd && tagGate.edit) {
      setKbPaneTab("edit");
      setMainView("kb");
      setAgentOpen(false);
      setAgentInitUrl(undefined);
      setAgentEditContent(editCmd[1].trim());
      setToolCalls((prev) => [
        ...prev,
        {
          msgIdx,
          type: "编辑文档",
          detail: editCmd[1].trim().slice(0, 60),
          tab: "edit",
          sessionId: activeId,
        },
      ]);
    } else if (kbCmd) {
      setKbPaneTab("kb");
      setMainView("kb");
      setAgentOpen(false);
      setAgentInitUrl(undefined);
      setAgentEditContent(undefined);
      setToolCalls((prev) => [
        ...prev,
        {
          msgIdx,
          type: "打开知识库",
          detail: (kbCmd[1] || "查看/整理知识库条目").slice(0, 60),
          tab: "kb",
          sessionId: activeId,
        },
      ]);
    }
    // 显式搜索兜底：搜索模式开启时无需再说「搜索」，任何提问都自动生成文章
    // （除非 AI 已发工具指令或给出代码块）；桌面自动开面板、手机只出卡片
    if (
      !agentUsed &&
      browseAgentOn &&
      !viewCmd &&
      !kbSaveCmd &&
      !kbSaveIntent &&
      !browseCmd &&
      !searchCmd &&
      !editCmd &&
      !kbCmd
    ) {
      const isCode = /```/.test(reply) || /```[a-zA-Z]*\n/.test(reply);
      if (!isCode) {
        // 用 AI 从对话上下文提炼搜索关键词，避免把闲聊/追问当关键词（如"没有图片啊"）；
        // 关键词提炼是「快任务」→ 路由到 fast 角色（单模型时回落主模型，行为不变）
        const derived = await deriveSearchKeyword(
          routeModel(resolveModelRoles(effCfg), "fast"),
          allMsgs,
        );
        const q = (derived || t.trim()).slice(0, 60);
        if (q) {
          setAgentSearchNonce((n) => n + 1);
          triggerBrowse(q, "Search");
        }
      }
    }
    // 网络资料不再以卡片展示（浏览结果由浏览面板自动呈现），避免刷屏

    if (!reply.startsWith("错误") && replyText) learn(t, replyText);
    // Token 优化：简短回复（如"好的，我帮你查一下"）或仅含工具指令（[SEARCH:]/[VIEW:] 等）的
    // 引导性回复不触发人格学习——避免对每次搜索/浏览请求都白耗一次 AI 提炼调用
    const trivialReply =
      reply.trim().length < 30 || /\[(SEARCH|VIEW|BROWSE|EDIT|KB)/.test(reply);
    // auto-knowledge：对话完成后后台自动学习人格笔记 + 联网补充（不阻塞发送）
    if (
      !reply.startsWith("错误") &&
      !trivialReply &&
      !personaRunningRef.current
    ) {
      personaRunningRef.current = true;
      const pkSnapshot = personaKnowledge;
      const msgsSnapshot = allMsgs;
      const cfgSnapshot = effCfg;
      derivePersonaKnowledge(cfgSnapshot, msgsSnapshot, pkSnapshot)
        .then(({ note, keyword }) => {
          if (note) {
            setPersonaKnowledge((prev) => {
              // Mem0 风格：实体去重 + 上限（同一话题合并为最新一条，减少重复注入 token）
              const next = mergePersonaNote(prev, note, 12);
              if (next.trim() === prev.trim()) return prev;
              savePersonaKnowledge(pageId, next);
              queueBackupSync("persona"); // 人格笔记变更 → 自动备份
              return next;
            });
          }
          // 值得补充的话题：后台自动搜索，完成后记入人格笔记（供后续 AI 读取）
          if (keyword) {
            searchWithCache(keyword, {
              maxSources: 3,
              perSourceChars: 1500,
            })
              .then((r) => {
                if (r && r.article) {
                  setPersonaKnowledge((prev) => {
                    const next = mergePersonaNote(
                      prev,
                      `资料：${keyword}（已自动补充）`,
                      12,
                    );
                    if (next.trim() === prev.trim()) return prev;
                    savePersonaKnowledge(pageId, next);
                    queueBackupSync("persona"); // 人格笔记变更 → 自动备份
                    return next;
                  });
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {})
        .finally(() => {
          personaRunningRef.current = false;
        });
    }
    // 整轮结束（含搜索重答）：交互状态回到 idle/success，胶囊自动收起
    settleInteraction(failed ? "failed" : "completed");
  };

  // 「让 AI 继续」需要最新 send 闭包：每次渲染同步一次引用
  sendRef.current = send;

  const lastAssistant = [...messages]
    .reverse()
    .find((m) => m.role === "assistant");

  // 性能优化：lastAssistantContent 只在回复完成后（loading→false）提交，
  // 流式期间保持上一次稳定值，让 memo(AgentPanel) 不随每条 stream chunk 重渲染
  const lastAssistantRef = useRef<string | undefined>(undefined);
  lastAssistantRef.current = lastAssistant?.content;
  const [settledAssistant, setSettledAssistant] = useState<string | undefined>(
    undefined,
  );
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    if (wasLoadingRef.current && !loading) {
      setSettledAssistant(lastAssistantRef.current);
    }
    wasLoadingRef.current = loading;
  }, [loading]);

  // AgentPanel 稳定回调（配合 memo）：桌面/移动双实例共用，避免每次父组件重渲染重建引用
  const closeAgentPanel = useCallback(() => {
    refreshKb();
    setAgentOpen(false);
  }, [refreshKb]);
  const consumeKbOpen = useCallback(() => setAgentKbOpen(undefined), []);
  /** 侧边栏导航：切主视图（离开对话页时关闭右侧面板，避免两个面板同时存在） */
  const goNav = useCallback((id: string) => {
    if (id === "chat") {
      setMainView("chat");
    } else if (id === "workspace") {
      setMainView("workspace");
      setAgentOpen(false);
      setAgentEditContent(undefined);
    } else if (id === "kb" || id === "settings" || id === "study") {
      setMainView(id);
      if (id === "kb") setKbPaneTab("kb");
      setAgentOpen(false);
      setAgentEditContent(undefined);
    }
    if (window.innerWidth < 1024) setSidebarOpen(false);
  }, []);

  const onCustomSaved = useCallback(() => {
    setLocalCfg(getLocalCfg(pageId));
  }, [pageId]);

  // 「让 AI 继续」：产物详情里的续优化入口，需保持引用稳定（AgentPanel 是 memo 组件）
  const askAgent = useCallback((text: string) => {
    void sendRef.current(text);
  }, []);

  /** 设置页「插件与集成」里添加插件：回到对话页让 Agent 创建 */
  const handlePluginAsk = useCallback((text: string) => {
    setMainView("chat");
    window.setTimeout(() => void sendRef.current(text), 50);
  }, []);

  // 工具调用卡片已从 UI 移除：保持空数据，旧渲染分支自然不生效
  /** 本轮实时活动（工具调用）：已并入状态行，不再单独展示 */
  const liveActivities: ActivityItem[] = [];

  // Agent 面板「设置」tab 数据（desktop/mobile 双渲染共用一份；useMemo 稳定引用配合 AgentPanel memo）
  const settingsData: AgentSettingsProps = useMemo(
    () => ({
      pageId,
      canManage: !!canManage,
      hasCustom,
      botName: config.botName || "AI",
      deepseekReady,
      chatFontSize,
      onSetFontSize: (v) => {
        setChatFontSize(v);
        saveChatFontSize(v);
        queueBackupSync("settings"); // 设置变更 → 自动备份
      },
      onCustomSaved,
      allowCustomApi: customApiEnabled,
      ttsOn,
      onToggleTts: toggleTts,
      ttsVoice,
      onSetTtsVoice: setTtsVoicePersist,
      ttsSource,
      onSetTtsSource: setTtsSourcePersist,
      onTestTts: testTts,
      kbStoreMode,
      onSetKbStoreMode: changeKbStoreMode,
      avatar,
      onSetAvatar: setAvatarPersist,
      onClearAvatar: clearAvatarPersist,
      onAsk: handlePluginAsk,
    }),
    [
      pageId,
      canManage,
      hasCustom,
      config.botName,
      deepseekReady,
      chatFontSize,
      onCustomSaved,
      customApiEnabled,
      ttsOn,
      toggleTts,
      ttsVoice,
      setTtsVoicePersist,
      ttsSource,
      setTtsSourcePersist,
      testTts,
      kbStoreMode,
      changeKbStoreMode,
      refreshKb,
      avatar,
      setAvatarPersist,
      clearAvatarPersist,
      handlePluginAsk,
    ],
  );

  if (!consented) {
    return (
      <ConsentPage
        botName={config.botName || "AI 助手"}
        avatar={avatar}
        onAgree={() => {
          setConsented(true);
          try {
            localStorage.setItem(
              STORAGE_PREFIX + "consent_" + pageId,
              "1",
            );
          } catch {}
        }}
      />
    );
  }

  // 仅管理员可用的助手：普通访客无法访问
  if (config.adminOnly && !canManage) {
    return (
      <div className="flex h-full w-full items-center justify-center px-4 pb-safe pt-safe">
        <div className="w-full max-w-md rounded-card border border-line bg-surface p-6 text-center sm:p-8">
          <p className="text-base font-medium text-fg">
            此 AI 助手仅管理员可用
          </p>
          <p className="mt-1 text-sm text-fg-muted">
            请联系管理员调整适用范围。
          </p>
          <AppLink
            to="/"
            className="mt-4 inline-flex min-h-9 items-center text-sm text-accent hover:underline"
          >
            返回首页
          </AppLink>
        </div>
      </div>
    );
  }

  if (!effCfg.endpoint || !effCfg.apiKey || !effCfg.model) {
    if (!canManage && customApiEnabled) {
      // 未配置模型：直接把「接入模型」作为一页，而不是空白卡片 + 弹窗
      return (
        <div className="flex h-full w-full flex-col bg-bg">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="mx-auto w-full max-w-[34rem] animate-[kfade_0.3s_ease-out_both] px-6 pb-10 pt-[max(2.5rem,calc(env(safe-area-inset-top)+1.75rem))] sm:pt-14">
              <div className="flex items-center gap-2.5">
                {avatar ? (
                  <img
                    src={avatar}
                    alt=""
                    className="h-8 w-8 shrink-0 rounded-[10px] object-cover"
                  />
                ) : (
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-brand text-on-brand">
                    <svg
                      className="h-4 w-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9L12 3.5z" />
                    </svg>
                  </span>
                )}
                <span className="truncate text-sub font-medium text-fg">
                  {config.botName || "AI 助手"}
                </span>
              </div>

              <h1 className="mt-7 text-title font-semibold tracking-tight text-fg">
                连接一个模型
              </h1>
              <p className="mt-2 max-w-[30rem] text-sub leading-6 text-fg-muted">
                选择服务商并填写 API Key，即可开始对话。配置只保存在本机，之后可以随时在设置中修改。
              </p>

              <div className="mt-7">
                <LocalApiForm
                  pageId={pageId}
                  variant="page"
                  onSaved={onCustomSaved}
                />
              </div>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-full w-full items-center justify-center px-4 pb-safe pt-safe">
        <div className="w-full max-w-md text-center">
          <p className="text-sm font-medium text-fg">AI 对话未配置</p>
          <p className="mt-1 text-sub leading-relaxed text-fg-muted">
            请在后台「AI 管理」中配置模型接口后再使用。
          </p>
          <AppLink
            to="/"
            className="mt-4 inline-flex min-h-9 items-center text-sm text-accent hover:underline"
          >
            返回首页
          </AppLink>
        </div>
      </div>
    );
  }

  const iconBtn =
    "grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-control text-fg-muted transition duration-[var(--dur-quick)] ease-out hover:bg-sunken hover:text-fg active:bg-line/60";

  /** 在途生成属于哪个会话：send 的同步锁是唯一事实来源（不再单独维护 generatingId） */
  const generatingSessionId = sendLockRef.current?.sessionId ?? null;
  /** 当前会话是否在生成：切到别的会话后不把生成态错挂到当前会话上 */
  const busyHere =
    loading && (generatingSessionId === null || generatingSessionId === activeId);
  /** 另一个会话正在生成：顶部给出可跳回的提示，避免误以为当前会话卡住 */
  const generatingElsewhere =
    loading && !!generatingSessionId && generatingSessionId !== activeId
      ? sessions.find((s) => s.id === generatingSessionId)
      : undefined;

  /** 沉浸态：AI 回复首个字到达前的生成态仍占用原位，不重复渲染大消息卡 */
  const showGenerating =
    busyHere &&
    !(
      messages.length > 0 &&
      messages[messages.length - 1].role === "assistant" &&
      messages[messages.length - 1].content.trim()
    );
  /**
   * 沉浸态悬浮卡：最新一条 AI 消息（Markdown / 生成式 UI / 学习卡片都在里面）。
   * 输入栏与它在同一个容器里，展开向上生长，输入栏始终可用。
   */
  const composerTarget = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === "assistant") return { message: m, index: i };
    }
    return undefined;
  })();
  const composerPreview = composerTarget
    ? sanitizeGenUIText(
        stripToolCmds(stripEmotionTag(composerTarget.message.content)),
      ).slice(0, 180)
    : "";
  const composerKey = composerTarget
    ? `${composerTarget.message.id || `i${composerTarget.index}`}`
    : "empty";
  /**
   * 沉浸态消息列表只保留用户刚发出的那条；AI 正文由悬浮卡承载，
   * 失败/学习卡/待选选项也都在悬浮卡内，避免同一条内容出现两次。
   */
  const immersiveMessageCards = (() => {
    const last = messages[messages.length - 1];
    if (!last) return [] as Message[];
    return last.role === "user" ? [last] : ([] as Message[]);
  })();
  /** 悬浮卡内容：最新 AI 消息（Markdown / GenUI / 学习卡 / 失败重试都在原组件里复用） */
  const composerStreamingThis =
    !!composerTarget &&
    streaming &&
    composerTarget.index === messages.length - 1 &&
    composerTarget.message.role === "assistant";
  const composerCard = (
    <>
      {composerTarget && (
        <MessageItem
          key={composerKey}
          m={composerTarget.message}
          index={composerTarget.index}
          isStreamingMsg={composerStreamingThis}
          avatar={avatar}
          botName={config.botName || "AI"}
          fontSizeCls={fontSizeCls}
          onOpenAgent={handleOpenAgent}
          feedbackRating={feedbackRatingMap[composerTarget.index] || 0}
          onFeedback={handleMessageFeedback}
          busy={busyHere}
          onStudyAsk={handleStudyAsk}
          onOpenStudy={handleOpenStudy}
          collapsible={false}
          bubble={false}
          inCard
          onRetry={retryAssistant}
          onOpenSettings={openSettingsPage}
          thinkingMs={
            !composerStreamingThis ? loadThinkingMs(composerTarget.message.id) : undefined
          }
          thinkingStreaming={
            composerStreamingThis && liveThinking && busyHere
          }
          sessionId={activeId}
          choiceOptions={
            pendingChoiceForUi &&
            composerTarget.index === messages.length - 1
              ? pendingChoiceForUi.options
              : undefined
          }
          onChooseOption={
            pendingChoiceForUi && composerTarget.index === messages.length - 1
              ? (optionId) => void send(optionId)
              : undefined
          }
          conversationId={pageId}
          onGenUIAction={handleGenUIAction}
        />
      )}
    </>
  );

  /**
   * 沉浸态背诵：起点消息里带着复习卡（AI 开始背诵的那条），
   * 复习期间隐藏它，避免整张消息卡挡在角色前面；
   * 之后的解释回复（不含复习卡的新消息）仍显示在背诵面板上方。
   */
  const hideComposerCard =
    live2dImmersive &&
    learning.status !== "idle" &&
    !!composerTarget?.message.studyCards?.some((c) => c.kind === "review");

  /** 解释当前单词：交给 AI，但不打断本轮复习 */
  const handleReviewExplain = (front: string) => {
    if (busyHere || !front.trim()) return;
    void send(
      `我在背诵这张卡片：「${front}」。请用一两句话解释它的意思和记忆点，不要提前说答案。`,
    );
  };

  /** 结束背诵：先取成果快照再清空会话，然后让 AI 输出成果记录 */
  const handleReviewFinish = () => {
    if (busyHere) return;
    const summary = learningSummary(activeId);
    endLearning(activeId);
    if (!summary) return;
    void send(
      `我结束了这轮背诵：${formatLearningSummary(summary)}。请用简洁的成果记录告诉我：整体掌握情况、需要再巩固的卡片、下一步建议。`,
    );
  };

  const chatBody = (
    <div
      className={
        "relative flex h-full min-h-0 flex-col " +
        (live2dImmersive ? "bg-transparent" : "bg-surface")
      }
    >
      {/* 手机沉浸：Live2D 铺满整个对话页作为舞台背景，消息与输入浮在其前方 */}
      {live2dImmersive && (
        <div className="absolute inset-0 z-[var(--z-base)] overflow-hidden">
          <Live2DBackground />
        </div>
      )}
      {/* 手机沉浸：思考/检索状态胶囊挂在角色头顶锚点；正文交给底部悬浮消息卡 */}
      {live2dImmersive && (
        <Live2DInteractionCapsules snapshot={interactionSnapshot} />
      )}
      {/* 顶栏：菜单 / 品牌 / Agent 入口（无硬边框，随内容自然过渡） */}
      <div
        ref={headerRef}
        className={
          "relative z-[var(--z-sticky)] flex shrink-0 items-center gap-1 pb-2 pl-2 pr-2 pt-[max(0.5rem,env(safe-area-inset-top))] transition-colors duration-[var(--dur-base)] sm:pl-3 sm:pr-3 " +
          (live2dImmersive
            ? "bg-transparent"
            : "bg-surface/80 backdrop-blur-md")
        }
      >
        {/* 左侧：历史按钮（桌面切换侧边栏收起/展开，移动端打开抽屉） */}
        <button
          onClick={() => {
            if (window.innerWidth >= 1024)
              setSidebarCollapsed((v) => {
                const n = !v;
                try {
                  localStorage.setItem(
                    "kimo_ai_sidebar_collapsed",
                    n ? "1" : "0",
                  );
                } catch {}
                return n;
              });
            else setSidebarOpen(true);
          }}
          className={iconBtn}
          title="会话列表"
          aria-label="会话列表"
        >
          <svg
            className="h-[18px] w-[18px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
          >
            <path
              strokeLinecap="round"
              d="M4 7h16M4 12h16M4 17h10"
            />
          </svg>
        </button>

        {center ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {bots && bots.length > 1 ? (
              <div className="relative min-w-0">
                <button
                  ref={botBtnRef}
                  onClick={toggleBotMenu}
                  className="flex max-w-[190px] items-center gap-1.5 rounded-control px-1.5 py-1 text-sub font-semibold tracking-tight text-fg transition duration-[var(--dur-quick)] ease-out hover:bg-sunken active:bg-line/50"
                >
                  <BotAvatar
                    src={avatar}
                    name={config.botName || "AI"}
                    className="h-5 w-5"
                  />
                  <span className="min-w-0 truncate">
                    {config.botName || "AI"}
                  </span>
                  <svg
                    className={`h-3 w-3 shrink-0 text-fg-faint transition-transform duration-[var(--dur-quick)] ${botMenuOpen ? "rotate-180" : ""}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M19.5 8.25l-7.5 7.5-7.5-7.5"
                    />
                  </svg>
                </button>
                {botMenuOpen &&
                  botMenuPos &&
                  createPortal(
                    <>
                      <div
                        className="fixed inset-0 z-[var(--z-backdrop)]"
                        onClick={() => setBotMenuOpen(false)}
                      />
                      <div
                        className="fixed z-[var(--z-popover)] w-60 overflow-hidden rounded-card border border-line bg-surface py-1.5 shadow-float animate-[kpop_0.2s_var(--ease-soft)]"
                        style={{ left: botMenuPos.left, top: botMenuPos.top }}
                      >
                        {bots.map((b) => (
                          <button
                            key={b.id}
                            onClick={() => {
                              onSwitchBot?.(b.id);
                              setBotMenuOpen(false);
                            }}
                            className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition duration-[var(--dur-quick)] hover:bg-sunken ${b.id === pageId ? "font-medium text-fg" : "text-fg-muted"}`}
                          >
                            <BotAvatar src={b.config.avatar} name={b.name} />
                            <span className="min-w-0 flex-1 truncate">
                              {b.name}
                            </span>
                            {b.id === pageId && (
                              <span className="text-xs text-gray-400">✓</span>
                            )}
                          </button>
                        ))}
                      </div>
                    </>,
                    document.body,
                  )}
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                {avatar && (
                  <img
                    src={avatar}
                    alt=""
                    className="h-5 w-5 shrink-0 rounded-full object-cover"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sub font-semibold tracking-tight text-fg">
                      {config.botName || "AI 助手"}
                    </span>
                    {allPrompts.length > 1 && (
                      <select
                        value={activePromptIdx ?? ""}
                        onChange={(e) =>
                          setActivePromptIdx(
                            e.target.value === ""
                              ? null
                              : Number(e.target.value),
                          )
                        }
                        className="rounded-control border border-border-control bg-surface px-2 py-1 text-xs text-fg outline-none transition hover:border-fg-faint"
                      >
                        <option value="">默认</option>
                        {allPrompts.map((p, i) => (
                          <option key={i} value={i}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>
            )}
            <div className="flex-1" />
            <button
              onClick={() => {
                if (agentOpen) refreshKb();
                setAgentOpen((v) => {
                  if (!v) {
                    // 默认打开 Live2D 页面（角色即 AI 化身）；最后一条 AI 消息含 URL 时优先浏览
                    setAgentTab("live2d");
                    setAgentEditContent(undefined);
                    const last = messages[messages.length - 1];
                    if (last?.role === "assistant") {
                      const m = last.content.match(
                        /https?:\/\/[^\s<>"{}|\\^`\[\]]+/,
                      );
                      if (m) {
                        setAgentTab("artifacts");
                        setAgentInitUrl(m[0]);
                      }
                    }
                  }
                  return !v;
                });
              }}
              className={`relative ${iconBtn} ${agentOpen ? "text-fg" : ""}`}
              title={agentOpen ? "关闭 Agent" : "Agent 工具箱"}
              aria-label={agentOpen ? "关闭 Agent" : "Agent 工具箱"}
            >
              {agentOpen ? (
                isMobile ? (
                  /* 手机：叉号图标 */
                  <svg
                    className="h-[18px] w-[18px] animate-[kpop_0.2s_ease-out]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                  >
                    <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                ) : (
                  /* 电脑：右方向图标（与工具箱图标同尺寸 h-5 w-5） */
                  <svg
                    className="h-[18px] w-[18px] animate-[kpop_0.2s_ease-out]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M8.25 4.5l7.5 7.5-7.5 7.5"
                    />
                  </svg>
                )
              ) : (
                <svg
                  className="h-[18px] w-[18px]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21"
                  />
                </svg>
              )}
              {/* 移动端小提示：浏览/知识库/编辑器（仅对话页展示，避免箭头/气泡溢出到全屏子页上） */}
              {agentHint && mainView === "chat" && (
                <span className="pointer-events-none absolute -bottom-9 right-0 z-[var(--z-dropdown)] whitespace-nowrap rounded-xl bg-fg px-3 py-1.5 text-xs font-medium text-bg shadow-lg animate-[kfade_0.3s_ease-out]">
                  浏览 · 知识库 · 编辑器
                  <span
                    className="absolute right-3 top-0 -translate-y-1/2 rotate-45 border-l border-t border-fg bg-fg"
                    style={{ width: 6, height: 6 }}
                  />
                </span>
              )}
            </button>
            {canManage && (
              <button
                onClick={onManage}
                className="shrink-0 rounded-control px-2.5 py-1.5 text-xs text-fg-muted transition hover:bg-sunken hover:text-fg"
              >
                管理
              </button>
            )}
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <AppLink
              to="/"
              className="flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800"
              title="返回首页"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18"
                />
              </svg>
              <span className="hidden text-sm sm:block">返回</span>
            </AppLink>
            {avatar && (
              <img
                src={avatar}
                alt=""
                className="h-7 w-7 shrink-0 rounded-full object-cover"
              />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                  {config.botName || "AI 助手"}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 另一会话正在生成：明确提示并提供一键跳回，当前会话不误显示生成中 */}
      {generatingElsewhere && (
        <div className="relative z-[var(--z-sticky)] mx-auto flex w-full max-w-3xl shrink-0 px-3 pb-1.5 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-control bg-sunken/70 px-3 py-1.5 text-xs text-fg-muted">
            <span
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">
              「{generatingElsewhere.title}」正在生成…
            </span>
            <button
              onClick={() => selectSession(generatingElsewhere.id)}
              className="shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 font-medium text-accent transition hover:bg-accent-soft"
            >
              查看
            </button>
          </div>
        </div>
      )}

      {/* 手机沉浸：Live2D 已铺满舞台；这里只留出可穿透的空白，让角色露出并接收点按/拖拽 */}
      {live2dImmersive && (
        <div className="pointer-events-none min-h-0 flex-1" aria-hidden />
      )}

      {/* 消息区：桌面为常规列表；手机沉浸只展示最新一条，内容超高时可滚动。
          沉浸区最大高度按角色人脸安全区限制（36dvh），保证角色头部不被消息卡片盖住 */}
      <div
        ref={live2dImmersive ? msgListRef : null}
        onScroll={live2dImmersive ? onScroll : undefined}
        className={
          "relative z-[var(--z-sticky)] min-h-0 " +
          (live2dImmersive
            ? immersiveFocus
              ? "hidden"
              : "no-scrollbar max-h-[36dvh] shrink overflow-y-auto overscroll-contain touch-pan-y landscape:max-h-[32dvh]"
            : "flex-1")
        }
      >
        <div
          ref={live2dImmersive ? null : msgListRef}
          onScroll={live2dImmersive ? undefined : onScroll}
          className={
            live2dImmersive
              ? "px-3 pb-2 pt-1"
              : "absolute inset-0 z-[var(--z-sticky)] overflow-y-auto"
          }
        >
          <div
            className={
              live2dImmersive
                ? "mx-auto w-full max-w-3xl"
                : "mx-auto w-full max-w-3xl px-4 py-5 sm:px-8 sm:py-8"
            }
          >
                {/* 角色设定生成中：加载过程（阻止聊天，输入/发送已禁用） */}
                {loreLoading && (
                  <LoreLoadingCard
                    modelName={characterNameOf(currentModel || "")}
                  />
                )}
                {messages.length === 0 ? (
                  live2dImmersive ? (
                    learning.status === "idle" ? (
                      <div className="animate-[kfade_0.3s_ease-out] pb-3">
                        <div className="live2d-welcome-card">
                          <p className="live2d-welcome-card__title">
                            和 {config.botName || "Lumia Chat"} 说点什么
                          </p>
                          <p className="live2d-welcome-card__sub">
                            角色已经在这里了，随时可以开始
                          </p>
                        </div>
                      </div>
                    ) : null
                  ) : (
                  <div className="view-enter flex flex-col items-center pt-[14vh] text-center">
                    {avatar && (
                      <img
                        src={avatar}
                        alt={config.botName}
                        className="mb-6 h-[72px] w-[72px] rounded-full object-cover shadow-soft"
                      />
                    )}
                    <p className="text-2xl font-semibold tracking-[-0.02em] text-fg">
                      {config.botName || "AI 助手"}
                    </p>
                    <p className="mt-2 text-sm text-fg-muted">
                      今天想聊点什么？也可以直接让我整理知识或生成内容。
                    </p>
                    <EmptyStateFeatures
                      className="mt-9 max-w-lg"
                      onPick={(s) => {
                        void send(s);
                      }}
                    />
                  </div>
                  )
                ) : (
                  <>
                    {needsMarkdown && !markdownReady ? (
                      <div className="py-8 text-center text-xs text-fg-muted">
                        正在加载消息…
                      </div>
                    ) : (
                      messages.length > 0 &&
                      !(live2dImmersive && showGenerating) &&
                      (live2dImmersive
                        ? learning.status === "idle"
                          ? immersiveMessageCards
                          : []
                        : messages
                      ).map((m, idx) => {
                        const i = live2dImmersive ? messages.length - 1 : idx;
                        const isStreamingThis =
                          streaming &&
                          i === messages.length - 1 &&
                          m.role === "assistant";
                        const cachedThinkMs =
                          m.role === "assistant" && !isStreamingThis
                            ? loadThinkingMs(m.id)
                            : undefined;
                        return (
                          <MessageItem
                            key={live2dImmersive ? `latest-${i}` : i}
                            m={m}
                            index={i}
                            isStreamingMsg={
                              streaming &&
                              i === messages.length - 1 &&
                              m.role === "assistant"
                            }
                            avatar={avatar}
                            botName={config.botName || "AI"}
                            fontSizeCls={fontSizeCls}
                            onOpenAgent={handleOpenAgent}
                            feedbackRating={feedbackRatingMap[i] || 0}
                            onFeedback={handleMessageFeedback}
                            busy={busyHere}
                            onStudyAsk={handleStudyAsk}
                            onOpenStudy={handleOpenStudy}
                            collapsible={live2dImmersive}
                            bubble={live2dImmersive}
                            onRetry={retryAssistant}
                            onOpenSettings={openSettingsPage}
                            thinkingMs={cachedThinkMs}
                            thinkingStreaming={
                              isStreamingThis && liveThinking && busyHere
                            }
                            sessionId={activeId}
                            choiceOptions={
                              pendingChoiceForUi &&
                              i === messages.length - 1
                                ? pendingChoiceForUi.options
                                : undefined
                            }
                            onChooseOption={
                              pendingChoiceForUi &&
                              i === messages.length - 1
                                ? (optionId) => void send(optionId)
                                : undefined
                            }
                            conversationId={pageId}
                            onGenUIAction={handleGenUIAction}
                          />
                        );
                      }))}
                    {/* 沉浸：生成态由头部胶囊承载，大消息卡不再出现 */}
                    {/* 思考先到、正文未到：只给一行「正在思考…」，不展示模型原文 */}
                    {!live2dImmersive &&
                      liveThinking &&
                      streaming &&
                      !(
                        messages.length > 0 &&
                        messages[messages.length - 1].role === "assistant"
                      ) && (
                        <div className="max-w-[72ch] py-1 sm:pl-11">
                          <ThinkingBlock streaming />
                        </div>
                      )}
                    {/* 桌面：沿用极简状态行（搜索/生成 + 当前动作 + 条数） */}
                    {!live2dImmersive && busyHere && (
                      <SearchStatusLine
                        isSearch={!!(searchPlan || searching)}
                        activity={liveActivities[liveActivities.length - 1]}
                        count={dialogResults.length}
                      />
                    )}
                    {/* 检索完成：一行文字入口，不加边框/背景 */}
                    {!loading && dialogResults.length > 0 && (
                      <button
                        onClick={() => {
                          setAgentTab("artifacts");
                          setAgentOpen(true);
                        }}
                        className="inline-flex items-center gap-1 py-1 text-xs text-fg-muted transition hover:text-accent"
                      >
                        <svg
                          className="h-3 w-3"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <circle cx="11" cy="11" r="7" />
                          <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
                        </svg>
                        已检索 {dialogResults.length} 条 · 查看
                      </button>
                    )}
                    {limitReached && !hasCustom && customApiEnabled && (
                      <div className="flex justify-center pt-3">
                        <button
                          onClick={() => setApiModalOpen(true)}
                          className="rounded-full border border-gray-300 bg-white px-4 py-2 text-xs text-gray-600 transition hover:border-gray-500 hover:text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300"
                        >
                          配置自定义 API 消除限制
                        </button>
                      </div>
                    )}
                  </>
                )}
                {/* Anki 学习：桌面在消息流里原地更新；沉浸态由底部悬浮卡承载 */}
                {learning.status !== "idle" && !live2dImmersive && (
                  <div className="group flex chat-message-enter gap-3 py-3 sm:py-4">
                    {avatar && (
                      <img
                        src={avatar}
                        alt={config.botName || "AI"}
                        className="mt-0.5 h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-line/60"
                      />
                    )}
                    <div className="min-w-0 max-w-[72ch] flex-1">
                      <LearningCard conversationId={activeId} />
                    </div>
                  </div>
                )}
                <div ref={bottomRef} />
              </div>
            </div>
          </div>

      {/* 沉浸「看角色」：消息区收起后给出恢复入口 */}
      {live2dImmersive && immersiveFocus && (
        <div className="relative z-[var(--z-sticky)] flex shrink-0 justify-center pb-1">
          <button
            onClick={() => setImmersiveFocus(false)}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-fg-muted shadow-soft backdrop-blur transition hover:text-fg"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 6h16M4 12h16M4 18h10" />
            </svg>
            显示消息
          </button>
        </div>
      )}

      {/* 长会话：用户上翻离开底部后，提供不占布局的「回到底部」 */}
      {!live2dImmersive && !stick && messages.length > 0 && (
        <div className="pointer-events-none relative z-[var(--z-sticky)] -mt-9 flex shrink-0 justify-center">
          <button
            onClick={() => {
              setStick(true);
              stickRef.current = true;
              const el = msgListRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs text-fg-muted shadow-soft transition duration-[var(--dur-quick)] hover:text-fg"
            aria-label="回到底部"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 5v14m0 0l-6-6m6 6l6-6" />
            </svg>
            回到底部
          </button>
        </div>
      )}

      {/* 输入栏：ChatGPT 风格整合，按钮统一尺寸；手机沉浸浮在角色舞台之上 */}
      <div
        className={
          "relative z-[var(--z-sticky)] shrink-0 px-3 pt-2 sm:px-6 " +
          (live2dImmersive
            ? "bg-gradient-to-t from-bg via-bg/95 to-transparent " +
              (inputFocused
                ? "pb-2"
                : "pb-[max(1.25rem,calc(env(safe-area-inset-bottom)+1rem))]")
            : "bg-surface pb-3 sm:pb-5")
        }
      >
        <div className="mx-auto w-full max-w-3xl">
          {/* 可关闭的圆角小卡片（网络模式 search/view / 附加文件 / 搜索中） */}

          {/* KB附件卡片 */}
          {kbAttachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {kbAttachments.map((a) => (
                <span
                  key={a.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs text-blue-700 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300"
                >
                  {a.title.slice(0, 20)}
                  <button
                    onClick={() =>
                      setKbAttachments((prev) =>
                        prev.filter((x) => x.id !== a.id),
                      )
                    }
                    className="text-blue-400 hover:text-blue-600"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {(attachedFile || (!live2dImmersive && (searching || searchPlan))) && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {/* 分段搜索进度：沉浸态由头部状态胶囊承载，不再漂浮在此 */}
              {!live2dImmersive && searchPlan && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                  <svg
                    className="h-3.5 w-3.5 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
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
                  {searchPlan && "正在搜索…"}
                </span>
              )}
              {/* searching 通用卡：已有 searchPlan 分段进度卡时不再重复渲染（避免两个"正在搜索…"） */}
              {!live2dImmersive && searching && !searchPlan && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                  <svg
                    className="h-3.5 w-3.5 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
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
                  正在搜索…
                </span>
              )}
              {attachedFile && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                  文件：{attachedFile}
                  <button
                    onClick={() => setAttachedFile("")}
                    className="text-gray-400 transition hover:text-gray-600"
                    aria-label="移除文件"
                  >
                    ×
                  </button>
                </span>
              )}
            </div>
          )}
          {/* 沉浸态：消息卡 + 输入栏合成一个悬浮容器（卡片在上、输入栏在下，共享圆角/边框/阴影） */}
          <div
            className={
              live2dImmersive
                ? "overflow-hidden rounded-[24px] border border-line/60 bg-surface/95 shadow-float backdrop-blur-md"
                : ""
            }
          >
            {live2dImmersive && composerTarget && !hideComposerCard && (
              <Live2DMessageComposer
                preview={composerPreview}
                content={composerCard}
                messageKey={`${composerKey}-${learning.status}`}
                streaming={composerStreamingThis}
                hint={config.botName || "AI"}
              />
            )}
            {/* 背诵进行中：只留必要的卡片要素，不再显示整张 AI 消息卡 */}
            {live2dImmersive && learning.status !== "idle" && (
              <Live2DReviewPanel
                conversationId={activeId}
                busy={busyHere}
                onExplain={handleReviewExplain}
                onFinish={handleReviewFinish}
              />
            )}
          <div
            className={
              "flex items-end gap-1.5 p-1.5 pl-2 transition duration-[var(--dur-quick)] ease-out " +
              (live2dImmersive
                ? "bg-transparent pt-2"
                : "rounded-sheet border border-line bg-surface-raised shadow-soft focus-within:border-accent/45 focus-within:shadow-card")
            }
          >
            {/* 原有收缩菜单：模式 / Live2D / 知识库入口 */}
            <div className="relative">
              <button
                ref={kbAnchorRef}
                onClick={() => {
                  setChatPrefsOpen((v) => !v);
                  setKbPickerOpen(false);
                }}
                className={
                  "grid h-9 w-9 shrink-0 place-items-center rounded-full text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300 " +
                  (chatPrefsOpen || kbPickerOpen
                    ? "bg-gray-100 text-gray-600 dark:bg-gray-800"
                    : "")
                }
                title="知识库条目"
                aria-label="知识库条目"
              >
                <svg
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M14.5 4l-5 16" />
                </svg>
              </button>
              {chatPrefsOpen && (
                <ChatPreferences
                  live2dOn={live2dOn}
                  onToggleLive2d={toggleLive2d}
                  selectedKbCount={kbAttachments.length}
                  onOpenKb={() => {
                    setChatPrefsOpen(false);
                    setKbPickerOpen(true);
                  }}
                  anchorRef={kbAnchorRef}
                  onClose={() => setChatPrefsOpen(false)}
                />
              )}
              {kbPickerOpen && (
                <KbPicker
                  selected={kbSelectedIds}
                  onToggle={onKbPickerToggle}
                  anchorRef={kbAnchorRef}
                  onClose={() => setKbPickerOpen(false)}
                />
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".md,.markdown,text/markdown"
              onChange={onUpload}
              className="hidden"
            />
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={
                loading
                  ? generatingElsewhere
                    ? `「${generatingElsewhere.title}」正在生成…`
                    : "正在生成回复…"
                  : `向 ${config.botName || "AI"} 发送消息…`
              }
              disabled={loading || (loreLoading && !live2dImmersive)}
              rows={1}
              enterKeyHint="send"
              style={{ resize: "none" }}
              className="no-scrollbar max-h-40 min-h-[38px] min-w-0 flex-1 self-center bg-transparent px-2 py-2 text-sm leading-6 text-fg outline-none placeholder:text-fg-faint disabled:opacity-50 sm:text-body"
            />
            <button
              onClick={() => {
                void send();
              }}
              type="button"
              title="发送消息"
              aria-label="发送消息"
              disabled={
                loading ||
                (loreLoading && !live2dImmersive) ||
                !input.trim() ||
                cooldown > 0
              }
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand text-on-brand shadow-soft transition duration-[var(--dur-quick)] ease-out hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:bg-line-strong disabled:text-fg-faint disabled:shadow-none"
            >
              {cooldown > 0 ? (
                <span className="text-xs font-medium">{cooldown}</span>
              ) : (
                <svg
                  className="h-4 w-4 translate-x-px"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <path d="M3.478 2.404a.75.75 0 00-.926.941l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.404z" />
                </svg>
              )}
            </button>
          </div>
          </div>
          {/* 手机沉浸不展示键盘快捷键提示，把垂直空间留给角色与消息 */}
          {!live2dImmersive && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-xs leading-4 text-fg-faint">
              <span className="shrink-0">Shift+Enter 换行 · AI 生成内容仅供参考</span>
              <PowerlineFooter
                model={effCfg.model}
                usage={agentUsage}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );

  /** 会话过滤：保留原始索引，拖动排序仍作用于完整列表 */
  const sessionQuery = wsQuery.trim().toLowerCase();
  const visibleSessions = sessions
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => !sessionQuery || s.title.toLowerCase().includes(sessionQuery));

  const sidebar = (
    <div className="flex h-full w-full flex-col bg-bg pt-[env(safe-area-inset-top)]">
      {/* 顶部：新建会话（主操作）+ 常驻搜索；窄屏抽屉提供显式收起 */}
      <div className="px-3 pb-1.5 pt-3">
        <div className="flex items-center gap-2">
          <button
            onClick={newSession}
            className="flex h-10 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-control bg-brand px-3 text-sub font-medium text-on-brand transition duration-[var(--dur-quick)] ease-out hover:opacity-90 active:scale-[0.99] active:bg-brand/90"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path strokeLinecap="round" d="M12 5v14m7-7H5" />
            </svg>
            新建会话
          </button>
          {/* 窄屏抽屉：显式收起；桌面端用顶栏菜单按钮折叠 */}
          <button
            onClick={() => setSidebarOpen(false)}
            className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-control text-fg-faint transition-colors duration-[var(--dur-quick)] hover:bg-sunken hover:text-fg lg:hidden"
            title="收起会话列表"
            aria-label="收起会话列表"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        {/* 搜索常驻：按标题过滤，Enter 直接打开第一条匹配会话 */}
        <div className="mt-2 flex h-9 items-center gap-2 rounded-control bg-sunken/70 px-3 transition duration-[var(--dur-quick)] focus-within:bg-surface focus-within:ring-1 focus-within:ring-accent/25">
          <svg
            className="h-3.5 w-3.5 shrink-0 text-fg-faint"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            value={wsQuery}
            onChange={(e) => setWsQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setWsQuery("");
              if (e.key === "Enter" && visibleSessions[0])
                selectSession(visibleSessions[0].s.id);
            }}
            placeholder="搜索会话…"
            aria-label="搜索会话"
            className="min-w-0 flex-1 bg-transparent text-meta text-fg outline-none placeholder:text-fg-faint"
          />
          {wsQuery && (
            <button
              onClick={() => setWsQuery("")}
              className="shrink-0 cursor-pointer rounded p-0.5 text-fg-faint transition hover:text-fg"
              aria-label="清空搜索"
            >
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        {syncStatus.state === "syncing" && (
          <div className="mt-2 flex items-center justify-center gap-1.5 rounded-control bg-surface px-3 py-1.5 text-xs text-fg-muted">
            <svg
              className="h-3 w-3 animate-spin text-warning"
              viewBox="0 0 24 24"
              fill="none"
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
            正在同步到 Notion…
          </div>
        )}
      </div>
      {/* 会话区标题：与底部功能导航区分，避免把知识库/设置误当成会话 */}
      <div className="flex shrink-0 items-baseline justify-between px-4 pb-1 pt-1 text-xs text-fg-faint">
        <span className="font-medium">对话</span>
        <span className="tabular-nums" title="会话数量">
          {sessionQuery
            ? `${visibleSessions.length}/${sessions.length}`
            : sessions.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain px-3 pb-2">
        {sessions.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-sunken/70 text-fg-faint">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z"
                />
              </svg>
            </span>
            <p className="text-sub font-medium text-fg">还没有会话</p>
            <p className="text-xs leading-relaxed text-fg-faint">
              新建会话后即可开始对话，历史记录保存在本机。
            </p>
            <button
              onClick={newSession}
              className="mt-1 inline-flex cursor-pointer items-center gap-1 rounded-control px-2.5 py-1.5 text-xs font-medium text-accent transition hover:bg-accent-soft"
            >
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path strokeLinecap="round" d="M12 5v14m7-7H5" />
              </svg>
              新建会话
            </button>
          </div>
        )}
        {sessions.length > 0 && sessionQuery && visibleSessions.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
            <span className="grid h-9 w-9 place-items-center rounded-full bg-sunken/70 text-fg-faint">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.35-4.35" />
              </svg>
            </span>
            <p className="text-sub font-medium text-fg">没有匹配的会话</p>
            <p className="text-xs leading-relaxed text-fg-faint">
              试试其他关键词，或清空搜索查看全部会话。
            </p>
            <button
              onClick={() => setWsQuery("")}
              className="mt-1 cursor-pointer rounded-control px-2.5 py-1.5 text-xs font-medium text-accent transition hover:bg-accent-soft"
            >
              清空搜索
            </button>
          </div>
        )}
        {visibleSessions.map(({ s, idx }) => {
          const active = s.id === activeId;
          const generating = s.id === generatingSessionId;
          const isDragging = dragIdx === idx;
          const isDragOver =
            dragOverIdx === idx && dragIdx !== null && dragIdx !== idx;
          const editing = s.id === editingSessionId;
          return (
            <div
              key={s.id}
              onContextMenu={(e) => {
                if (editing) return;
                e.preventDefault();
                openSessionMenuAt(
                  s.id,
                  (e.currentTarget as HTMLElement).getBoundingClientRect(),
                );
              }}
              onPointerDown={(e) => {
                if (e.pointerType === "mouse" || editing) return;
                const el = e.currentTarget as HTMLElement;
                if (longPressRef.current)
                  window.clearTimeout(longPressRef.current.timer);
                const timer = window.setTimeout(() => {
                  if (!longPressRef.current) return;
                  longPressRef.current.fired = true;
                  suppressSessionClickRef.current = s.id;
                  openSessionMenuAt(s.id, el.getBoundingClientRect());
                }, 500);
                longPressRef.current = {
                  timer,
                  fired: false,
                  x: e.clientX,
                  y: e.clientY,
                };
              }}
              onPointerMove={(e) => {
                // 滑动超过 10px 视为滚动，取消长按；轻微抖动不误伤
                if (longPressRef.current && !longPressRef.current.fired) {
                  const dx = e.clientX - longPressRef.current.x;
                  const dy = e.clientY - longPressRef.current.y;
                  if (dx * dx + dy * dy > 100) {
                    window.clearTimeout(longPressRef.current.timer);
                    longPressRef.current = null;
                  }
                }
              }}
              onPointerUp={() => {
                if (longPressRef.current) {
                  window.clearTimeout(longPressRef.current.timer);
                  longPressRef.current = null;
                }
              }}
              onPointerCancel={() => {
                if (longPressRef.current) {
                  window.clearTimeout(longPressRef.current.timer);
                  longPressRef.current = null;
                }
              }}
              onPointerLeave={() => {
                if (longPressRef.current) {
                  window.clearTimeout(longPressRef.current.timer);
                  longPressRef.current = null;
                }
              }}
              draggable={!editingSessionId}
              onDragStart={(e) => handleSessionDragStart(e, idx)}
              onDragOver={(e) => handleSessionDragOver(e, idx)}
              onDrop={(e) => handleSessionDrop(e, idx)}
              onDragEnd={handleSessionDragEnd}
              className={`group relative flex h-10 max-sm:h-11 items-center rounded-xl pr-0.5 transition-colors duration-[var(--dur-quick)] ease-out ${active ? "bg-accent-soft/80 font-medium text-fg" : "text-fg-muted hover:bg-sunken/60 hover:text-fg"} ${isDragging ? "opacity-50" : ""} ${isDragOver ? "ring-1 ring-inset ring-accent/25" : ""}`}
            >
              {/* 激活态左侧竖条：明确但克制 */}
              {active && (
                <span className="absolute left-0 top-1/2 h-3.5 w-[2px] -translate-y-1/2 rounded-full bg-accent/80" />
              )}
              {editing ? (
                <input
                  autoFocus
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") setEditingSessionId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="mx-3 h-7 min-w-0 flex-1 rounded-md border border-border-control bg-surface px-1.5 py-0.5 text-xs text-fg outline-none"
                />
              ) : (
                <button
                  type="button"
                  draggable={false}
                  onClick={() => {
                    if (suppressSessionClickRef.current === s.id) {
                      suppressSessionClickRef.current = null;
                      return;
                    }
                    selectSession(s.id);
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "ContextMenu" ||
                      (e.shiftKey && e.key === "F10")
                    ) {
                      e.preventDefault();
                      openSessionMenuAt(
                        s.id,
                        e.currentTarget.getBoundingClientRect(),
                      );
                    }
                  }}
                  title={active ? `${s.title}（当前会话）` : s.title}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl px-3 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/40"
                >
                  {generating && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
                      title="正在生成"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <span
                    className={`w-9 shrink-0 text-right text-xs tabular-nums transition-opacity duration-[var(--dur-quick)] group-hover:opacity-0 max-sm:hidden ${
                      active ? "text-accent/70" : "text-fg-faint"
                    }`}
                    title={formatSessionTime(s.updatedAt || s.createdAt)}
                  >
                    {formatSessionTime(s.updatedAt || s.createdAt)}
                  </span>
                </button>
              )}
              {!editing && (
                <button
                  type="button"
                  draggable={false}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    sessionMenuTriggerRef.current = e.currentTarget;
                    openSessionMenuAt(
                      s.id,
                      e.currentTarget.getBoundingClientRect(),
                    );
                  }}
                  aria-label={`会话操作：${s.title}`}
                  aria-haspopup="menu"
                  aria-expanded={sessionMenu?.id === s.id}
                  title="会话操作"
                  className="relative z-[1] grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-lg text-fg-faint opacity-0 transition duration-[var(--dur-quick)] hover:bg-sunken hover:text-fg group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
                >
                  <svg
                    className="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <circle cx="5" cy="12" r="1.5" />
                    <circle cx="12" cy="12" r="1.5" />
                    <circle cx="19" cy="12" r="1.5" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {/* 底部固定导航：工作区 / 设置（资料、学习、产物已并入工作区，避免重复入口） */}
      <div className="shrink-0 px-3 pb-1 pt-1.5">
        <nav className="space-y-0.5">
          {(
            [
              {
                id: "workspace",
                label: "工作区",
                d: "M4 6.5A2.5 2.5 0 016.5 4h3A2.5 2.5 0 0112 6.5v3A2.5 2.5 0 019.5 12h-3A2.5 2.5 0 014 9.5v-3zM14 6.5A2.5 2.5 0 0116.5 4h1A2.5 2.5 0 0120 6.5v1A2.5 2.5 0 0117.5 10h-1A2.5 2.5 0 0114 7.5v-1zM4 16.5A2.5 2.5 0 016.5 14h1A2.5 2.5 0 0110 16.5v1A2.5 2.5 0 017.5 20h-1A2.5 2.5 0 014 17.5v-1zM14 15.5a2.5 2.5 0 012.5-2.5h1a2.5 2.5 0 012.5 2.5v3a2.5 2.5 0 01-2.5 2.5h-1a2.5 2.5 0 01-2.5-2.5v-3z",
              },
              {
                id: "settings",
                label: "设置",
                d: "M12 15.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zm7.4-3.5a7.4 7.4 0 00-.1-1.2l2-1.5-2-3.4-2.3 1a7.6 7.6 0 00-2-1.2L14.7 3h-4l-.3 2.7a7.6 7.6 0 00-2 1.2l-2.3-1-2 3.4 2 1.5a7.4 7.4 0 000 2.4l-2 1.5 2 3.4 2.3-1a7.6 7.6 0 002 1.2l.3 2.7h4l.3-2.7a7.6 7.6 0 002-1.2l2.3 1 2-3.4-2-1.5c.07-.4.1-.8.1-1.2z",
              },
            ] as const
          ).map((it) => {
            const on = mainView === it.id;
            return (
              <button
                key={it.id}
                onClick={() => goNav(it.id)}
                className={
                  "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-control px-2.5 text-left text-sub transition-colors duration-[var(--dur-quick)] ease-out " +
                  (on
                    ? "bg-accent-soft font-medium text-accent"
                    : "text-fg-muted hover:bg-sunken/60 hover:text-fg")
                }
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={it.d} />
                </svg>
                {it.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 底部：主题 + 站点名，固定在安全区上方 */}
      <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
        {dailyLimit > 0 && (
          <div className="mb-1 flex items-center justify-between px-2 text-xs text-fg-faint">
            <span>额度</span>
            <span className="tabular-nums">
              {dailyRemaining}/{dailyLimit}
            </span>
          </div>
        )}
        {/* 主题切换：Auto / 亮 / 暗 三态（默认 Auto 跟随系统） */}
        <div
          role="group"
          aria-label="主题"
          className="mt-1.5 flex items-center gap-1 rounded-control bg-sunken/70 p-1"
        >
          <button
            onClick={() => setThemeMode("auto")}
            title="自动（跟随系统）"
            aria-label="自动主题"
            aria-pressed={themeMode === "auto"}
            className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg p-1.5 transition duration-[var(--dur-quick)] ${themeMode === "auto" ? "bg-surface text-fg shadow-[0_1px_2px_rgba(0,0,0,0.05)]" : "text-fg-faint hover:text-fg"}`}
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 3a9 9 0 010 18z" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <button
            onClick={() => setThemeMode("light")}
            title="亮色"
            aria-label="亮色主题"
            aria-pressed={themeMode === "light"}
            className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg p-1.5 transition duration-[var(--dur-quick)] ${themeMode === "light" ? "bg-surface text-fg shadow-[0_1px_2px_rgba(0,0,0,0.05)]" : "text-fg-faint hover:text-fg"}`}
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z"
              />
            </svg>
          </button>
          <button
            onClick={() => setThemeMode("dark")}
            title="暗色"
            aria-label="暗色主题"
            aria-pressed={themeMode === "dark"}
            className={`flex flex-1 cursor-pointer items-center justify-center rounded-lg p-1.5 transition duration-[var(--dur-quick)] ${themeMode === "dark" ? "bg-surface text-fg shadow-[0_1px_2px_rgba(0,0,0,0.05)]" : "text-fg-faint hover:text-fg"}`}
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z"
              />
            </svg>
          </button>
        </div>
        {/* 品牌与免责声明：单行紧凑，降低权重 */}
        <div className="mt-2 flex items-center justify-between gap-2 px-1">
          <span className="truncate text-xs font-medium text-fg-muted">
            Lumia Chat
          </span>
          <span className="shrink-0 text-xs text-fg-faint">
            AI 生成仅供参考
          </span>
        </div>
      </div>
    </div>
  );

  // 桌面端侧边栏（可折叠）：保持挂载，仅做宽度/透明度过渡，避免折叠瞬间内容跳变
  const desktopSidebar = (
    <div
      aria-hidden={sidebarCollapsed}
      inert={sidebarCollapsed}
      className={
        "hidden shrink-0 overflow-hidden transition-[width,opacity] duration-[var(--dur-base)] ease-[var(--ease-soft)] lg:block " +
        (sidebarCollapsed ? "w-0 opacity-0" : "w-[280px] opacity-100")
      }
    >
      <div
        className={
          "h-full transition-transform duration-[var(--dur-base)] ease-[var(--ease-soft)] " +
          (sidebarCollapsed ? "-translate-x-2" : "translate-x-0")
        }
      >
        {sidebar}
      </div>
    </div>
  );

  const mobileSidebar = (
    <div
      aria-hidden={!sidebarOpen}
      inert={!sidebarOpen}
      className={`fixed inset-0 z-[var(--z-modal)] transition-opacity duration-[var(--dur-base)] lg:hidden ${
        sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0"
      }`}
    >
      <div
        className={`absolute inset-0 bg-black/25 backdrop-blur-[2px] transition-opacity duration-[var(--dur-base)] ${
          sidebarOpen ? "opacity-100" : "opacity-0"
        }`}
        onClick={() => setSidebarOpen(false)}
      />
      <div
        className={`absolute inset-y-0 left-0 w-[min(86vw,300px)] bg-bg shadow-float transition-transform duration-[var(--dur-base)] ease-[var(--ease-soft)] ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {sidebar}
      </div>
    </div>
  );

  const agentSidebar = (
    <Suspense fallback={null}>
      <>
      {/* 桌面端：右侧可拖拽面板 + 滑入动画 */}
      <div
        ref={agentPanelRef}
        className="hidden shrink-0 overflow-hidden transition-all duration-[var(--dur-base)] ease-[var(--ease-soft)] lg:block"
        style={{
          width: agentOpen ? agentWidth : 0,
          borderLeftWidth: agentOpen ? undefined : 0,
        }}
      >
        <div className="relative flex h-full w-full">
          {/* 拖拽手柄 */}
          <div
            className="absolute left-0 top-0 z-[var(--z-sticky)] h-full w-4 cursor-col-resize hover:bg-gray-300/30 active:bg-gray-400/40 dark:hover:bg-gray-600/30"
            onMouseDown={onResizeDown}
          />
          {agentOpen && (
            <div className="min-w-0 flex-1 animate-[kfade_0.25s_ease-out]">
              <MemoAgentPanel
                onClose={closeAgentPanel}
                initUrl={agentInitUrl}
                initTab={agentTab}
                searchNonce={agentSearchNonce}
                initEditContent={agentEditContent}
                lastAssistantContent={settledAssistant}
                pageId={pageId}
                onKbChanged={refreshKb}
                settings={settingsData}
                kbOpen={agentKbOpen}
                onKbOpenConsumed={consumeKbOpen}
                live2dOn={l2dEnabled}
                onTabChange={setAgentTab}
                allowWebAutoDetect={browseAgentOn}
                artifacts={artifacts}
                activeArtifactId={activeArtifactId}
                onSelectArtifact={setActiveArtifactId}
                onDeleteArtifact={deleteArtifact}
                onBrowseArtifact={onBrowseArtifact}
                onAsk={askAgent}
              />
            </div>
          )}
        </div>
      </div>
      {/* 移动端：底部滑入，无模糊遮罩 */}
      {agentOpen && (
        <div className="fixed inset-0 z-[var(--z-modal)] lg:hidden pointer-events-none">
          <div className="absolute inset-x-0 bottom-0 top-[calc(env(safe-area-inset-top)+52px)] pointer-events-auto animate-[kslideUp_0.35s_var(--ease-soft)] overflow-hidden rounded-t-sheet border-t border-line bg-surface shadow-float">
            <MemoAgentPanel
              onClose={closeAgentPanel}
              initUrl={agentInitUrl}
              initTab={agentTab}
              searchNonce={agentSearchNonce}
              initEditContent={agentEditContent}
              lastAssistantContent={settledAssistant}
              pageId={pageId}
              onKbChanged={refreshKb}
              settings={settingsData}
              kbOpen={agentKbOpen}
              onKbOpenConsumed={consumeKbOpen}
              live2dOn={l2dEnabled}
              onTabChange={setAgentTab}
              allowWebAutoDetect={browseAgentOn}
              artifacts={artifacts}
              activeArtifactId={activeArtifactId}
              onSelectArtifact={setActiveArtifactId}
              onDeleteArtifact={deleteArtifact}
              onBrowseArtifact={onBrowseArtifact}
              onAsk={askAgent}
            />
          </div>
        </div>
      )}
      </>
    </Suspense>
  );

  const layout = (
    <div
      className={
        "flex h-full min-h-0 overflow-hidden " +
        fontSizeCls +
        " " +
        (live2dImmersive ? "" : "bg-bg")
      }
      // 手机沉浸：跟随 visualViewport（地址栏/软键盘）收缩，输入框不被顶出屏幕
      style={
        live2dImmersive && viewportH
          ? { height: `${viewportH}px` }
          : undefined
      }
    >
      {desktopSidebar}
      <div className="relative z-[var(--z-sticky)] flex min-h-0 min-w-0 flex-1 flex-col">
        {chatBody}
        {/* 全屏子页：工作区 / 知识库 / 学习库 / 设置（从顶栏下方开始，不遮侧边栏与顶栏） */}
        {mainView !== "chat" && (
          <div
            className="view-enter absolute inset-x-0 bottom-0 z-[var(--z-dropdown)] overflow-hidden bg-surface"
            style={{ top: headerH }}
          >
            {mainView === "workspace" ? (
              <Suspense fallback={null}>
                <LazyWorkspaceView
                  pageId={pageId}
                  sessionId={activeId}
                  onOpenItem={handleOpenWorkspaceItem}
                />
              </Suspense>
            ) : mainView === "study" ? (
              <Suspense fallback={null}>
                <LazyStudyWorkspace
                  onAsk={(t) => {
                    setMainView("chat");
                    window.setTimeout(() => void sendRef.current(t), 50);
                  }}
                  focusSubjectId={studyFocusId}
                />
              </Suspense>
            ) : (
              <div className="flex h-full min-h-0 flex-col bg-surface">
                {/* 页面标题（全屏页保留顶栏与侧边栏）；设置页标题与下方卡片同宽对齐 */}
                <div
                  className={
                    "shrink-0 pb-4 pt-6 " +
                    (mainView === "kb" ? "px-7" : "px-4 sm:px-8")
                  }
                >
                  <div
                    className={
                      mainView === "kb"
                        ? ""
                        : "mx-auto w-full max-w-3xl"
                    }
                  >
                    <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg">
                      {mainView === "kb" ? "知识库" : "设置"}
                    </h1>
                    <p className="mt-1.5 text-sub text-fg-muted">
                      {mainView === "kb"
                        ? "页面树 · 全文搜索 · Notion 双向同步"
                        : "模型 API · 搜索数据源 · 外观与数据同步"}
                    </p>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <Suspense fallback={null}>
                  <MemoAgentPanel
                    fullscreen
                    onClose={() => setMainView("chat")}
                    initUrl={agentInitUrl}
                    initTab={mainView === "kb" ? kbPaneTab : mainView}
                    searchNonce={agentSearchNonce}
                    initEditContent={agentEditContent}
                    lastAssistantContent={settledAssistant}
                    pageId={pageId}
                    onKbChanged={refreshKb}
                    settings={settingsData}
                    kbOpen={agentKbOpen}
                    onKbOpenConsumed={consumeKbOpen}
                    live2dOn={l2dEnabled}
                    onTabChange={setAgentTab}
                    allowWebAutoDetect={browseAgentOn}
                    artifacts={artifacts}
                    activeArtifactId={activeArtifactId}
                    onSelectArtifact={setActiveArtifactId}
                    onDeleteArtifact={deleteArtifact}
                    onBrowseArtifact={onBrowseArtifact}
                    onAsk={askAgent}
                  />
                  </Suspense>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {mainView === "chat" && agentSidebar}
      {mobileSidebar}
      {/* 会话操作菜单（portal：避免被侧边栏滚动容器裁剪） */}
      {sessionMenu &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[var(--z-backdrop)]"
              onClick={() => setSessionMenu(null)}
              aria-hidden
            />
            <div
              role="menu"
              aria-label="会话操作"
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                setSessionMenu(null);
                sessionMenuTriggerRef.current?.focus();
              }}
              className="fixed z-[var(--z-popover)] w-[152px] overflow-hidden rounded-card border border-line bg-surface p-1 shadow-float animate-[kpop_0.16s_var(--ease-soft)]"
              style={{ left: sessionMenu.left, top: sessionMenu.top }}
            >
              <button
                role="menuitem"
                autoFocus
                onClick={(e) => {
                  const target = sessions.find((s) => s.id === sessionMenu.id);
                  setSessionMenu(null);
                  if (target) startRename(e, target);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sub text-fg-muted transition hover:bg-sunken hover:text-fg"
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"
                  />
                </svg>
                重命名
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const target = sessions.find((s) => s.id === sessionMenu.id);
                  setSessionMenu(null);
                  if (target) setConfirmSession(target);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sub text-danger transition hover:bg-danger/10"
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2"
                  />
                </svg>
                删除
              </button>
            </div>
          </>,
          document.body,
        )}
      <ConfirmDialog
        open={!!confirmSession}
        title="删除会话"
        message={
          confirmSession
            ? `「${confirmSession.title}」将被删除，此操作不可恢复。`
            : ""
        }
        confirmText="删除"
        danger
        onConfirm={() => {
          if (confirmSession) deleteSession(confirmSession.id);
          setConfirmSession(null);
        }}
        onCancel={() => setConfirmSession(null)}
      />
    </div>
  );

  return (
    <>
      <LocalApiModal
        open={apiModalOpen}
        onClose={() => setApiModalOpen(false)}
        pageId={pageId}
        botName={config.botName || "AI"}
        onSaved={onCustomSaved}
      />
      <ArticleComposerModal
        open={articleOpen}
        onClose={() => setArticleOpen(false)}
      />
      {storageError && (
        <div
          role="alert"
          className="fixed inset-x-3 top-3 z-[var(--z-toast)] mx-auto max-w-xl rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-lg dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
        >
          <div className="flex items-start gap-3">
            <span className="flex-1">
              本机存储写入失败（可能已满）：新消息、知识库和设置可能无法保存。请先导出备份，再删除旧会话。
            </span>
            <button
              type="button"
              className="shrink-0 rounded border border-current px-2 py-0.5"
              onClick={exportSessionsBackup}
            >
              导出会话
            </button>
            <button
              type="button"
              aria-label="关闭提示"
              className="shrink-0 px-1 text-lg leading-none"
              onClick={() => setStorageError(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {layout}
    </>
  );
}
