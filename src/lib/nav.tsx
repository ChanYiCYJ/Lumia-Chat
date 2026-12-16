// 轻量站内导航：替代 react-router-dom 在本单页应用里的 Link/useLocation/useNavigate。
// 目的：把 react-router（首屏约 85 KB）从主 chunk 移除，同时保持 pushState + 返回键行为。
import {
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  window.addEventListener("popstate", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("popstate", callback);
  };
}

function getPathname(): string {
  return window.location.pathname;
}

/** 当前 pathname（pushState / popstate 后自动刷新） */
export function usePathname(): string {
  return useSyncExternalStore(subscribe, getPathname, getPathname);
}

/** 站内跳转：不刷新页面，保留浏览器返回键 */
export function navigate(to: string): void {
  const next = to || "/";
  if (next === window.location.pathname + window.location.search + window.location.hash) return;
  window.history.pushState(null, "", next);
  notify();
}

/** 站内链接：修饰键/中键点击仍走浏览器默认行为（新标签打开等） */
export function AppLink({
  to,
  children,
  onClick,
  ...rest
}: {
  to: string;
  children: ReactNode;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
