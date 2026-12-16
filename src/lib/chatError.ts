/**
 * 对话失败信息的人话化
 * ------------------------------------------------------------------
 * 模型接口抛错时，Error.message 里常带整段网关 JSON（含 request_id、stack 路径），
 * 直接塞进消息流会让用户看到一串不可读的技术文本。这里把常见失败归类成
 * 「一句事实 + 一个可执行建议」，原文只保留在控制台，不上屏。
 *
 * - 纯函数，便于单测；不依赖 DOM
 * - 只做展示层收敛，不改变重试/上报逻辑
 */

export type ChatErrorKind = "auth" | "quota" | "network" | "server" | "other";

export interface ChatErrorInfo {
  kind: ChatErrorKind;
  /** 上屏的一句话（≤ 40 字，不含 JSON / 状态码原文） */
  title: string;
  /** 补充说明（可空）：告诉用户下一步做什么 */
  hint?: string;
}

/** 从任意错误里抽出 HTTP 状态码（兼容 "HTTP 401"、"status: 429"、"{...401...}"） */
export function pickStatus(text: string): number | undefined {
  const m =
    text.match(/\b(?:http|status|code)\D{0,3}([45]\d{2})\b/i) ||
    text.match(/\b([45]\d{2})\b/);
  return m ? Number(m[1]) : undefined;
}

/** 抹掉 JSON 片段、request_id、URL 查询串，避免把技术细节漏给用户 */
export function stripTechnical(text: string): string {
  return text
    .replace(/\{[\s\S]*\}/g, " ")
    .replace(/request[_-]?id["'\s:]*[\w-]+/gi, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 把模型/网关抛出的错误归成一类，并给出可上屏的文案。
 * @param err 捕获到的 Error 或任意字符串
 */
export function describeChatError(err: unknown): ChatErrorInfo {
  const raw =
    err instanceof Error
      ? `${err.message}`
      : typeof err === "string"
        ? err
        : "";
  const status = pickStatus(raw);
  const lower = raw.toLowerCase();

  if (status === 401 || status === 403 || /unauthorized|invalid.*api.?key|api key/.test(lower)) {
    return {
      kind: "auth",
      title: "鉴权失败：API Key 无效或已过期",
      hint: "到设置里重新填写 Key，或改用其他模型服务商",
    };
  }
  if (status === 402 || status === 429 || /quota|rate limit|insufficient/.test(lower)) {
    return {
      kind: "quota",
      title: "额度不足或请求过于频繁",
      hint: "稍等一会儿再试，或换一个可用额度的 Key",
    };
  }
  if (status === 404) {
    return {
      kind: "other",
      title: "接口地址或模型不存在",
      hint: "检查设置里的接口地址与模型名是否拼写正确",
    };
  }
  if (
    status === undefined &&
    /failed to fetch|networkerror|load failed|timeout|aborted|econn|dns/.test(lower)
  ) {
    return {
      kind: "network",
      title: "网络连接中断，本次回复没有生成",
      hint: "检查网络或代理后重试",
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      kind: "server",
      title: `模型服务暂时不可用（${status}）`,
      hint: "这是服务端问题，稍后重试通常可恢复",
    };
  }
  const cleaned = stripTechnical(raw).replace(/^错误[:：]\s*/, "");
  // 已经是中文人话（如「该模型不支持工具调用」）就不再包一层前缀
  if (cleaned && /[\u4e00-\u9fa5]/.test(cleaned) && !/[{}]/.test(raw)) {
    return { kind: "other", title: cleaned.slice(0, 60) };
  }
  return {
    kind: "other",
    title: cleaned ? `本次回复没有生成：${cleaned.slice(0, 40)}` : "本次回复没有生成",
  };
}
