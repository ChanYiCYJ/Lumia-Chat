/**
 * 生成式 UI 渲染器
 * ------------------------------------------------------------------
 * - 使用 OpenUI 官方 Renderer + 白名单组件库，模型输出只能声明组件，无法执行任意代码；
 * - 流式：isStreaming 让解析器边生成边渲染，表单交互在流式中自动禁用；
 * - 交互状态按「会话 + 消息 + 代码块」持久化，刷新后恢复；
 * - 动作统一抛给上层（AIChat）执行，渲染层不直接写业务数据；
 * - 渲染异常降级为一行提示，不影响同一消息里的文字内容。
 */
import {
  Component,
  memo,
  useEffect,
  useMemo,
  useRef,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { Renderer } from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/intelligent-ui-library";
import { useTheme } from "../lib/theme";
import { genuiLibrary } from "../lib/genui/library";
import {
  loadGenUIState,
  saveGenUIState,
} from "../lib/genui/protocol";
import type { GenUIActionEvent } from "../lib/genui/types";

interface Props {
  code: string;
  streaming?: boolean;
  conversationId: number;
  /** 会话内唯一：消息 id（或下标）+ 代码块序号 */
  messageKey: string;
  onAction?: (event: GenUIActionEvent) => void;
}

class GenUIErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 只记录，不把堆栈展示给用户（也避免把模型输出当错误回灌给模型）
    console.warn("[genui] render failed", error.message, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="my-1 rounded-lg border border-line/70 bg-surface px-3 py-2 text-xs text-fg-muted">
          这个交互界面渲染失败，文字内容已保留。
        </div>
      );
    }
    return this.props.children;
  }
}

export const GenerativeUIBlock = memo(function GenerativeUIBlock({
  code,
  streaming,
  conversationId,
  messageKey,
  onAction,
}: Props) {
  const { theme } = useTheme();
  const timer = useRef<number | null>(null);
  // 只在挂载 / 消息变化时读取一次，避免每次渲染同步读 localStorage
  const initialState = useMemo(
    () => loadGenUIState(conversationId, messageKey),
    [conversationId, messageKey],
  );
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <GenUIErrorBoundary>
      <ThemeProvider mode={theme}>
        <div
          className="genui-block my-1 max-w-full overflow-x-auto"
          data-genui-message={messageKey}
        >
          <Renderer
            response={code}
            library={genuiLibrary}
            isStreaming={!!streaming}
            initialState={initialState}
            onStateUpdate={(state) => {
              if (timer.current !== null) window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => {
                saveGenUIState(conversationId, messageKey, state);
              }, 250);
            }}
            onAction={(event) => {
              onAction?.(event as unknown as GenUIActionEvent);
            }}
            onError={(errors) => {
              // 流式期间出现未知引用是正常现象；最终失败由错误边界兜底。
              // 非流式仍报错说明模型生成的程序不符合组件 Schema，记录便于排查。
              if (!streaming && errors.length) {
                console.warn("[genui] schema errors", errors.slice(0, 5));
              }
            }}
          />
        </div>
      </ThemeProvider>
    </GenUIErrorBoundary>
  );
});

export default GenerativeUIBlock;
