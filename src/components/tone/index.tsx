import {
  useEffect,
  useId,
  useRef,
  type ComponentPropsWithRef,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";

/**
 * Tone UI 组件层（v1.2 · Tone DOM Contract v1）
 *
 * 全部组件直接输出官方 `.tone-*` 类名与 data-* 状态钩子，样式来自
 * `src/styles/tone-components.css`（官方公式化 CSS 抽取）+ `tone-ui.css`（变体补齐），
 * props 命名与官方 `ToneButton` / `ToneCard` / `ToneField` / `ToneInput` 保持一致，
 * 因此后续若切换到官方 registry（Base UI 版）不需要改调用方。
 */

export const cx = (...parts: Array<string | false | null | undefined>) =>
  parts.filter(Boolean).join(" ");

/* ============================== Button ============================== */

export type ToneButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "destructive"
  | "link"
  | "accent";

export type ToneButtonSize =
  | "xs"
  | "sm"
  | "md"
  | "lg"
  | "icon"
  | "icon-sm"
  | "icon-lg";

export interface ToneButtonProps
  extends ComponentPropsWithRef<"button"> {
  variant?: ToneButtonVariant;
  size?: ToneButtonSize;
  loading?: boolean;
}

export function ToneButton({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ToneButtonProps) {
  const iconOnly = size.startsWith("icon");
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || loading}
      data-variant={variant}
      data-size={size}
      data-loading={loading ? "true" : undefined}
      aria-busy={loading || undefined}
      className={cx(
        "tone-btn tone-focus",
        iconOnly ? "tone-press-icon" : "tone-btn-optical",
        className,
      )}
    >
      <span className="tone-btn-label">{children}</span>
      {loading && (
        <span className="tone-btn-spinner" aria-hidden="true">
          <span className="tone-spinner" />
        </span>
      )}
    </button>
  );
}

/* =============================== Card =============================== */

export function ToneCard({
  variant = "default",
  radius = "lg",
  interactive = false,
  className,
  children,
  ...rest
}: {
  variant?: "default" | "subtle";
  radius?: "md" | "lg";
  interactive?: boolean;
  className?: string;
  children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children">) {
  return (
    <div
      {...rest}
      data-variant={variant === "subtle" ? "subtle" : undefined}
      data-radius={radius}
      data-interactive={interactive ? "true" : undefined}
      className={cx("tone-card", className)}
    >
      {children}
    </div>
  );
}

export function ToneCardHeader({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return <div className={cx("tone-card-header", className)}>{children}</div>;
}

export function ToneCardTitle({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return <h3 className={cx("tone-card-title", className)}>{children}</h3>;
}

export function ToneCardBody({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return <div className={cx("tone-card-body", className)}>{children}</div>;
}

export function ToneCardFooter({
  className,
  children,
}: {
  className?: string;
  children?: ReactNode;
}) {
  return <div className={cx("tone-card-footer", className)}>{children}</div>;
}

/* =============================== Field ============================== */

export function ToneField({
  label,
  hint,
  error,
  htmlFor,
  required = false,
  children,
  className,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  htmlFor?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("tone-field", className)}>
      {label && (
        <label className="tone-label" htmlFor={htmlFor}>
          {label}
          {required && (
            <span className="tone-label-required" aria-hidden="true">
              *
            </span>
          )}
        </label>
      )}
      {children}
      {error ? (
        <p className="tone-field-error">{error}</p>
      ) : hint ? (
        <p className="tone-field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

/* =============================== Input ============================== */

export interface ToneInputProps
  extends Omit<ComponentPropsWithRef<"input">, "size"> {
  size?: "sm" | "md" | "lg";
  leadingIcon?: ReactNode;
  trailing?: ReactNode;
  onClear?: () => void;
  wrapperClassName?: string;
}

export function ToneInput({
  size = "md",
  leadingIcon,
  trailing,
  onClear,
  wrapperClassName,
  className,
  value,
  ...rest
}: ToneInputProps) {
  const input = (
    <input
      {...rest}
      value={value}
      data-size={size}
      className={cx("tone-input", className)}
    />
  );

  const showClear = Boolean(onClear) && String(value ?? "").length > 0;

  if (!leadingIcon && !trailing && !showClear) return input;

  return (
    <div className={cx("tone-input-group", wrapperClassName)} data-size={size}>
      {leadingIcon && (
        <span className="tone-field-trigger-trailing" aria-hidden="true">
          {leadingIcon}
        </span>
      )}
      {input}
      {showClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label="清空"
          className="grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-sm text-[var(--tone-ink-faint)] transition-colors hover:text-[var(--tone-ink)]"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
      {trailing}
    </div>
  );
}

export function ToneTextarea({
  className,
  ...rest
}: ComponentPropsWithRef<"textarea">) {
  return <textarea {...rest} className={cx("tone-textarea", className)} />;
}

export function ToneSelect({
  className,
  wrapperClassName,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { wrapperClassName?: string }) {
  return (
    <span
      className={cx(
        "relative flex w-full items-center",
        wrapperClassName,
      )}
    >
      <select {...rest} className={cx("tone-input tone-select", className)}>
        {children}
      </select>
      <svg
        className="tone-select-chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </span>
  );
}

/* =============================== Badge ============================== */

export function ToneBadge({
  tone = "neutral",
  size = "sm",
  icon,
  className,
  children,
}: {
  tone?: "neutral" | "accent" | "success" | "warning" | "destructive";
  size?: "sm" | "md";
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span
      data-tone={tone}
      data-size={size}
      className={cx("tone-badge", className)}
    >
      {icon && <span className="tone-badge-icon">{icon}</span>}
      {children}
    </span>
  );
}

/* =============================== Switch ============================= */

export function ToneSwitch({
  checked,
  onChange,
  label,
  disabled = false,
  id,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-state={checked ? "checked" : "unchecked"}
      className="tone-switch tone-focus"
    >
      <span className="tone-switch-thumb" />
    </button>
  );
}

/* ============================= Segmented ============================ */

export function ToneSegmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label?: string;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx("tone-segmented", className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className="tone-segmented-item"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ============================== ListRow ============================= */

export function ToneListRow({
  selected = false,
  onClick,
  className,
  children,
  ...rest
}: {
  selected?: boolean;
  onClick?: () => void;
  className?: string;
  children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "onClick" | "children">) {
  return (
    <div
      {...rest}
      data-selected={selected ? "true" : undefined}
      onClick={onClick}
      className={cx("tone-list-cell", className)}
    >
      {children}
    </div>
  );
}

/* ============================== Dialog ============================== */

export function ToneDialog({
  open,
  onClose,
  title,
  description,
  footer,
  children,
  width = "32rem",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  width?: string;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)]">
      <div className="tone-dialog-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-state="open"
        className="tone-dialog-content"
        style={{ width: `min(calc(100vw - 2rem), ${width})` }}
      >
        <div className="tone-dialog-header">
          <h2 className="tone-dialog-title" id={titleId}>
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="tone-overlay-close grid h-7 w-7 cursor-pointer place-items-center rounded-[var(--tone-radius-sm)] text-[var(--tone-ink-muted)] transition-colors hover:bg-[var(--tone-bg-hover)] hover:text-[var(--tone-ink)]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        {description && (
          <p className="tone-dialog-body m-0 mb-3">{description}</p>
        )}
        {children}
        {footer && <div className="tone-dialog-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ============================ EmptyState ============================ */

export function ToneEmptyState({
  icon,
  title,
  description,
  actions,
  compact = false,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="tone-empty">
        {icon && <span className="tone-empty-icon">{icon}</span>}
        <p className="tone-empty-state-title">{title}</p>
        {description && (
          <p className="m-0 text-sub leading-relaxed text-[var(--tone-ink-faint)]">
            {description}
          </p>
        )}
        {actions && <div className="tone-empty-state-actions">{actions}</div>}
      </div>
    );
  }
  return (
    <div className="tone-status-view">
      {icon && <span className="tone-empty-icon">{icon}</span>}
      <p className="tone-status-view-title">{title}</p>
      {description && (
        <p className="m-0 max-w-[38ch] text-[var(--tone-ink-muted)]">
          {description}
        </p>
      )}
      {actions && <div className="tone-empty-state-actions">{actions}</div>}
    </div>
  );
}

/* ============================ Page / Section ======================== */

export function TonePageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="tone-page-head">
      <div className="min-w-0">
        <h1 className="tone-page-title">{title}</h1>
        {description && <p className="tone-page-desc">{description}</p>}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}

export function ToneSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("tone-section", className)}>
      {(title || actions) && (
        <div className="tone-section-head">
          <div className="min-w-0">
            {title && <h2 className="tone-section-title">{title}</h2>}
            {description && <p className="tone-section-desc">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function ToneSettingRow({
  label,
  description,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="tone-setting-row">
      <div className="min-w-[14rem] flex-1">
        <p className="tone-setting-label">{label}</p>
        {description && <p className="tone-setting-desc">{description}</p>}
      </div>
      <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    </div>
  );
}
