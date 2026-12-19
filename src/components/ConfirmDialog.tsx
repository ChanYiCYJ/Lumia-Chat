import type { ReactNode } from "react";
import { ToneButton, ToneDialog } from "./tone";

/**
 * 友好确认弹窗（数据操作保护）：替代 window.confirm。
 * 视觉层切到 Tone UI 官方 Dialog（.tone-dialog-content + 底衬 + 底部操作区），
 * 桌面居中、窄屏自适应，危险操作使用 destructive 变体。
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmText = "确认",
  cancelText = "取消",
  danger = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  return (
    <ToneDialog
      open={open}
      onClose={onCancel}
      title={title}
      description={message}
      width="26rem"
      footer={
        <>
          <ToneButton variant="ghost" onClick={onCancel}>
            {cancelText}
          </ToneButton>
          <ToneButton
            variant={danger ? "destructive" : "primary"}
            onClick={onConfirm}
          >
            {confirmText}
          </ToneButton>
        </>
      }
    >
      {children}
    </ToneDialog>
  );
}
