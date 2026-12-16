// Live2D 加载占位 —— 站点的打字机加载动画（TypeWriter + $ loading ...）
// 关键：加载/切换角色时带覆盖背景，完全盖住底下（旧角色淡出、画面残留不会露出，不突兀）
// 有静态立绘时：立绘铺在背景上、加载文案下沉到底部，首开先看到角色而不是一片空白。
import { TypeWriter } from "./Spinner";

export function Live2DLoading({
  text = "正在加载角色…",
  poster,
}: {
  text?: string;
  /** 静态立绘 URL（贴图本身长缓存，不额外增加请求） */
  poster?: string;
}) {
  return (
    <div className="absolute inset-0 z-[var(--z-content)] flex animate-[kfade_0.2s_ease-out] flex-col items-center justify-center gap-2 bg-gray-50/95 dark:bg-gray-900/95">
      {poster && (
        <img
          data-live2d-poster="loading"
          src={poster}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain opacity-95"
        />
      )}
      <div
        className={
          poster
            ? // 有立绘：文案放顶部（角色头部上方是空背景），不会压在脸上，
              // 也不会被底部输入栏盖住
              "absolute inset-x-0 top-4 flex flex-col items-center gap-0.5"
            : "flex flex-col items-center gap-2"
        }
      >
        <TypeWriter
          text={text}
          loop
          className={
            "text-sm text-gray-500 dark:text-gray-400" +
            (poster ? " rounded-full bg-white/70 px-2 py-0.5 backdrop-blur-sm dark:bg-gray-900/70" : "")
          }
        />
        <p
          className={
            "font-mono text-xs text-gray-300 dark:text-gray-600" +
            (poster ? " rounded-full bg-white/60 px-2 dark:bg-gray-900/60" : "")
          }
        >
          $ loading ...
        </p>
      </div>
    </div>
  );
}
