import { createPortal } from "react-dom";
import { LocalApiForm } from "./LocalApiForm";

interface LocalApiModalProps {
  open: boolean;
  onClose: () => void;
  pageId: number;
  botName: string;
  onSaved: () => void;
}

/**
 * 模型接入弹窗：手机底部 sheet / 桌面居中。
 * 只负责外壳与关闭；配置逻辑全部复用 LocalApiForm。
 */
export function LocalApiModal({
  open,
  onClose,
  pageId,
  botName,
  onSaved,
}: LocalApiModalProps) {
  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-end justify-center sm:items-center sm:p-4">
      <div
        className="absolute inset-0 bg-[var(--tone-scrim)] backdrop-blur-[1px] scrim-in"
        onClick={onClose}
      />
      <div className="modal-in relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-sheet border border-line bg-surface sm:max-h-[85dvh] sm:rounded-sheet sm:shadow-float">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] sm:pt-4">
          <div className="min-w-0">
            <h3 className="text-body font-semibold tracking-tight text-fg">
              连接模型 · {botName}
            </h3>
            <p className="mt-0.5 text-xs leading-4 text-fg-muted">
              选择服务商并填写密钥，配置只保存在本机
            </p>
          </div>
          <button
            onClick={onClose}
            className="-mr-1 grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-control text-fg-muted transition hover:bg-[var(--tone-bg-hover)] hover:text-fg"
            aria-label="关闭"
          >
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-safe pt-4">
          <LocalApiForm
            pageId={pageId}
            variant="modal"
            onSaved={() => {
              onSaved();
              onClose();
            }}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
