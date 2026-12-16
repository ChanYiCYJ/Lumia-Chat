import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AIChat } from "./components/AIChat";
import { preloadFusionMarkdown } from "./lib/FusionMarkdownLazy";
import { ensureCharacterStore } from "./lib/character";
import { ThemeProvider } from "./lib/theme";
import { ToastProvider } from "./lib/toast";
import type { AIChatConfig } from "./lib/types";
import "./index.css";
import "./chat.css";

const config: AIChatConfig = {
  endpoint: "",
  apiKey: "",
  model: "",
  botName: "Lumia Chat",
  systemPrompt: "你是 Lumia Chat，一个准确、友好且乐于助人的 AI 助手。",
};

function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AIChat
          config={config}
          pageId={1}
          center
          enableCustomApi
          enableArticles={false}
        />
      </ToastProvider>
    </ThemeProvider>
  );
}

// 有历史助手消息时先拉取 Markdown 管线再首渲染：避免“纯文本 → Markdown”二次挂载；
// 空会话完全跳过，Markdown chunk 不会进入首屏网络。
async function bootstrap() {
  // Character Engine：只有存在旧 Live2D 数据且尚未迁移时才写入新 key；
  // 旧 key 不改不删，失败静默（不阻塞启动，也不影响旧版行为）。
  try {
    ensureCharacterStore();
  } catch {
    /* 迁移失败不影响启动 */
  }
  try {
    const stored = localStorage.getItem("kimo_chat_sessions_1");
    if (stored && stored.includes('"role":"assistant"')) await preloadFusionMarkdown();
  } catch {
    /* localStorage/chunk 不可用时交给 AIChat 内的按需加载兜底 */
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
