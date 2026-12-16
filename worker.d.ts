// worker.js 的最小类型声明：仅供 tsc（单测引用）通过，运行期由 Cloudflare Workers 加载。
export interface WorkerEnv {
  /** 后端地址（Secret），不带尾部斜杠 */
  API_BACKEND?: string;
  DEEPSEEK_API_KEY?: string;
  PIXIV_REFRESH_TOKEN?: string;
  /** Pixiv OAuth 客户端 ID（可选；缺省用 worker.js 内 Pixiv 官方 App 公开常量，非账号凭证） */
  PIXIV_CLIENT_ID?: string;
  /** Pixiv OAuth 客户端 Secret（可选；同为官方 App 公开常量，真正凭证是 PIXIV_REFRESH_TOKEN） */
  PIXIV_CLIENT_SECRET?: string;
  /** 追加的 CORS 白名单（逗号分隔），内置壳源见 src/lib/cors.ts */
  CORS_ALLOWED_ORIGINS?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

declare const worker: {
  fetch(request: Request, env?: WorkerEnv): Promise<Response>;
};

export default worker;
