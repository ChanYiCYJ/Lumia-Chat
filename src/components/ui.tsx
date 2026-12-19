import type { ReactNode } from "react";
import {
  ToneBadge,
  ToneButton,
  ToneCard,
  ToneEmptyState,
  ToneField,
  TonePageHeader,
  ToneSegmented,
  ToneSwitch,
} from "./tone";

type BadgeTone = "violet" | "gray" | "blue" | "green" | "amber" | "red";

/**
 * 徽标：历史 key（violet/gray/blue）保留调用方兼容，视觉统一收敛到 Tone neutral；
 * 只保留「成功 / 警告 / 危险」三种语义色。
 */
const TONE_MAP: Record<
  BadgeTone,
  "neutral" | "accent" | "success" | "warning" | "destructive"
> = {
  violet: "neutral",
  gray: "neutral",
  blue: "neutral",
  green: "success",
  amber: "warning",
  red: "destructive",
};

export function Badge({
  children,
  tone = "gray",
  className = "",
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <ToneBadge tone={TONE_MAP[tone]} className={className}>
      {children}
    </ToneBadge>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <ToneEmptyState
      icon={icon}
      title={title}
      description={description}
      actions={action}
    />
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-[var(--tone-radius-sm)] bg-[var(--tone-bg-muted)] ${className}`}
    />
  );
}

/* ===== 后台/通用共享设计 token（对齐 AI 前端精修风） ===== */

/**
 * 主按钮：深林绿实心 + 暖白字。
 * 只在真正的主要操作上使用（新建/发送/保存），普通操作请用 btnSoft。
 */
export const btnPrimary =
  "flex cursor-pointer items-center justify-center gap-1.5 rounded-control bg-brand px-3.5 py-2 text-sub font-medium text-on-brand transition duration-[var(--dur-quick)] ease-out hover:bg-[var(--tone-primary-hover)] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40";

/** 幽灵按钮（hairline 描边 + 中性文字，hover 只做很轻的底色变化） */
export const ghostBtn =
  "flex cursor-pointer items-center justify-center gap-1.5 rounded-control border border-line bg-transparent px-3 py-2 text-sub text-fg-muted transition duration-[var(--dur-quick)] ease-out hover:border-line-strong hover:bg-[var(--tone-bg-hover)] hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";

/** 次要按钮（ghostBtn 的语义别名，供表单/弹窗底栏使用） */
export const btnSoft = ghostBtn;

/** 可点击胶囊基础样式（预设、筛选、标签），最小 32px 命中区 */
export const chipCls =
  "inline-flex cursor-pointer items-center justify-center rounded-full border px-3 py-1.5 text-xs font-medium transition duration-[var(--dur-quick)] ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";

/** 胶囊未选中态 */
export const chipOff =
  "border-line bg-transparent text-fg-muted hover:border-line-strong hover:bg-[var(--tone-bg-hover)] hover:text-fg";

/** 胶囊选中态（Tone 单色选中面，不用彩色实心） */
export const chipOn =
  "border-line bg-[var(--tone-bg-selected)] text-fg font-medium";

/** 输入框统一��式 */
export const inputCls =
  "w-full rounded-control border border-line-strong bg-surface px-3 py-2 text-sub text-fg outline-none transition duration-[var(--dur-quick)] placeholder:text-fg-faint hover:border-[var(--tone-border-hover)] focus:border-fg";

/** 列表操作小按钮（文字按钮） */
export const rowBtn =
  "cursor-pointer rounded-[var(--tone-radius-sm)] px-2.5 py-1 text-xs font-medium transition duration-[var(--dur-quick)]";

/** 列表操作带边框按钮 */
export const rowBtnBorder =
  "cursor-pointer rounded-[var(--tone-radius-sm)] border border-line bg-transparent px-2.5 py-1 text-xs text-fg-muted transition duration-[var(--dur-quick)] hover:bg-sunken hover:text-fg";

/** 卡片容器（surface + hairline，静置无阴影，hover 轻微提升） */
export const cardCls = "rounded-card border border-line bg-surface";

/** 表单字段：标签 + 控件 + 可选说明（ToneField 兼容包装） */
export function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <ToneField label={label} hint={hint} htmlFor={htmlFor}>
      {children}
    </ToneField>
  );
}

/** 分段单选（等价于原生 radio，键盘可用；Tone 控制轨 + 浮起拇指） */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <ToneSegmented
      value={value}
      options={options}
      onChange={onChange}
      label={label}
      className="w-full max-w-[420px]"
    />
  );
}

/** 图标按钮（Tone icon 尺寸，选中态用 secondary 面） */
export function IconButton({
  label,
  onClick,
  active = false,
  disabled = false,
  className = "",
  children,
}: {
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ToneButton
      variant={active ? "secondary" : "ghost"}
      size="icon"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active || undefined}
      title={label}
      className={className}
    >
      {children}
    </ToneButton>
  );
}

/** 分区标题（14px，Tone 三级字重里只用 600） */
export function SectionTitle({
  children,
  right,
}: {
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-fg">{children}</h3>
      {right}
    </div>
  );
}

/** 后台页头：标题 + 可选说明 + 右侧主操作按钮 */
export function PageHeader({
  title,
  desc,
  action,
}: {
  title: string;
  desc?: ReactNode;
  action?: ReactNode;
}) {
  return <TonePageHeader title={title} description={desc} actions={action} />;
}

/** Notion「N」logo（官方品牌图标，用于替代 📓 emoji） */
export function NotionIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zM3.01 3.754l15.16-1.31c.56-.047.886.047.793.56L15.213 22.28c-.093.513-.373.652-.793.606L4.552 21.03c-.42-.047-.606-.233-.653-.653l-.934-16.074c-.047-.373.047-.606.045-.549z" />
    </svg>
  );
}

/** 圆角卡片（Tone 卡面：hairline 边界 + 轻阴影；暗色自动） */
export function Card({
  children,
  className = "",
  hover = false,
}: {
  children: ReactNode;
  className?: string;
  hover?: boolean;
}) {
  return (
    <ToneCard interactive={hover} className={className}>
      {children}
    </ToneCard>
  );
}

/** 行式开关（整行 44px 命中区，开关本体为 ToneSwitch） */
export function Switch({
  on,
  onChange,
  label,
  sub,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  sub?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 w-full items-center justify-between gap-3 py-1.5">
      {(label || sub) && (
        <span className="min-w-0">
          {label && (
            <span className="block text-sm font-medium text-fg">{label}</span>
          )}
          {sub && (
            <span className="mt-0.5 block text-xs leading-relaxed text-fg-faint">
              {sub}
            </span>
          )}
        </span>
      )}
      <ToneSwitch checked={on} onChange={onChange} />
    </div>
  );
}
