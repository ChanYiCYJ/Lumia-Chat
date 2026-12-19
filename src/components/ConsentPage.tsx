import { useState, type ReactNode } from "react";

/**
 * 使用前须知 / 授权页。
 *
 * 设计取向：让它成为正常使用流程的一步，而不是一份独立的法律声明。
 * - 纵向排版，仅用间距与分割线区分内容，不做悬浮卡片堆叠
 * - 把授权拆成可理解的独立项，勾选全部必要项后才能继续
 * - 完整隐私政策在当前页内展开阅读，不跳转、不弹窗
 */
export function ConsentPage({
  botName,
  avatar,
  onAgree,
}: {
  botName: string;
  avatar?: string;
  onAgree: () => void;
}) {
  const [privacyOk, setPrivacyOk] = useState(false);
  const [contentOk, setContentOk] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const canContinue = privacyOk && contentOk;

  return (
    <div className="tone-app flex h-full w-full flex-col bg-bg">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[34rem] animate-[kfade_0.3s_ease-out_both] px-6 pb-8 pt-[max(2.5rem,calc(env(safe-area-inset-top)+1.75rem))] sm:pt-16">
          {/* 品牌标识 */}
          <div className="flex items-center gap-3">
            {avatar ? (
              <img
                src={avatar}
                alt=""
                className="h-11 w-11 shrink-0 rounded-card object-cover"
              />
            ) : (
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-card bg-brand text-on-brand">
                <svg
                  className="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9L12 3.5z" />
                  <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
                </svg>
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-sub font-medium text-fg">
                {botName}
              </p>
              <p className="text-xs text-fg-muted">AI 陪伴与学习助手</p>
            </div>
          </div>

          <h1 className="mt-7 text-title font-semibold leading-tight tracking-tight text-fg">
            欢迎，开始之前先说明几件事
          </h1>
          <p className="mt-2 text-sub leading-6 text-fg-muted">
            这些内容决定了你的数据会去哪里、AI 能做什么。逐项确认后即可进入对话。
          </p>

          {/* 须知：只有分割线，没有卡片 */}
          <div className="mt-8 divide-y divide-line border-y border-line">
            <section className="py-4">
              <h2 className="text-sub font-semibold text-fg">
                数据与隐私
              </h2>
              <ul className="mt-2 space-y-1.5 text-sub leading-6 text-fg-muted">
                <li>
                  对话记录、设置与学习进度默认保存在你的浏览器本机；开启云端备份或
                  Notion 同步后，相关内容会发送到对应服务。
                </li>
                <li>
                  你填写的 API Key 仅保存在本机，发起对话时才会发送给你选择的模型服务商。
                </li>
                <li>
                  联网搜索、文章生成与网页抓取会在你主动使用时，把请求发送到对应的搜索或模型服务。
                </li>
              </ul>
            </section>

            <section className="py-4">
              <h2 className="text-sub font-semibold text-fg">
                内容与使用
              </h2>
              <ul className="mt-2 space-y-1.5 text-sub leading-6 text-fg-muted">
                <li>
                  AI 回复由第三方模型生成，仅供参考，重要信息请自行核实。
                </li>
                <li>
                  请勿输入密码、身份证号、银行卡号等敏感信息，也请勿用于违法违规用途。
                </li>
                <li>
                  受所用模型的额度限制，回复长度或频率可能受限。
                </li>
              </ul>
            </section>

            <section className="py-4">
              <h2 className="text-sub font-semibold text-fg">
                Live2D 与工具
              </h2>
              <ul className="mt-2 space-y-1.5 text-sub leading-6 text-fg-muted">
                <li>
                  虚拟形象的表情与动作在你的设备上实时渲染，不会额外上传摄像头或麦克风数据。
                </li>
                <li>
                  知识库、学习卡片与插件的数据保存在本机，或你主动连接的第三方服务中。
                </li>
              </ul>
            </section>
          </div>

          {/* 明确的分项授权 */}
          <div className="mt-6 space-y-1">
            <ConsentCheck
              checked={privacyOk}
              onChange={setPrivacyOk}
              label="我已阅读并同意上述数据处理与隐私说明"
            />
            <ConsentCheck
              checked={contentOk}
              onChange={setContentOk}
              label="我已了解 AI 生成内容的限制，并会遵守使用规范"
            />
          </div>

          {/* 完整隐私政策：本页内展开，不跳转 */}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => setPolicyOpen((v) => !v)}
              aria-expanded={policyOpen}
              className="inline-flex items-center gap-1 text-meta font-medium text-fg-muted transition hover:text-fg"
            >
              查看完整隐私政策
              <svg
                className={
                  "h-3 w-3 transition-transform duration-[var(--dur-base)] " +
                  (policyOpen ? "rotate-180" : "")
                }
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M19.5 8.25l-7.5 7.5-7.5-7.5"
                />
              </svg>
            </button>
            <div
              className={
                "grid transition-[grid-template-rows] duration-[var(--dur-base)] ease-[var(--ease-soft)] " +
                (policyOpen
                  ? "mt-3 grid-rows-[1fr] opacity-100"
                  : "grid-rows-[0fr] opacity-0")
              }
            >
              <div className="overflow-hidden">
                <div className="space-y-3 rounded-control bg-sunken/60 p-4 text-meta leading-6 text-fg-muted">
                  <PolicyItem title="本机存储">
                    对话记录、界面设置、知识库条目与学习进度默认保存在浏览器的
                    localStorage / IndexedDB 中。清除浏览器站点数据会一并删除这些内容。
                  </PolicyItem>
                  <PolicyItem title="模型服务">
                    使用自定义模型时，对话内容与系统提示词会发送到你配置的接口地址；
                    API Key 仅用于请求鉴权，不会写入日志或随对话内容外传。
                  </PolicyItem>
                  <PolicyItem title="搜索与抓取">
                    当你使用联网搜索、网页浏览或文章生成时，查询词与公开网页地址会发送给搜索服务；
                    抓取到的公开内容仅用于当次回答。
                  </PolicyItem>
                  <PolicyItem title="Live2D 资源">
                    角色模型文件可能从公开 CDN 或你导入的地址加载；表情、动作与口型在你的设备本地计算。
                  </PolicyItem>
                  <PolicyItem title="数据删除">
                    你可以在设置中清除模型 API 配置，或在浏览器中清除本站数据以删除全部本地记录。
                  </PolicyItem>
                  <PolicyItem title="联系与反馈">
                    对数据处理有疑问，可通过项目仓库的 GitHub Issues 联系我们。
                  </PolicyItem>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 底部操作：手机不滚动即可点，并避让安全区 */}
      <div className="shrink-0 border-t border-line bg-surface">
        <div className="mx-auto w-full max-w-[34rem] px-6 pb-[max(1rem,calc(env(safe-area-inset-bottom)+0.75rem))] pt-3">
          <button
            type="button"
            onClick={onAgree}
            disabled={!canContinue}
            className="flex min-h-10 w-full items-center justify-center rounded-control bg-brand px-4 text-sub font-medium text-on-brand transition duration-[var(--dur-quick)] ease-out hover:bg-[var(--tone-primary-hover)] active:scale-[0.995] disabled:cursor-not-allowed disabled:bg-[var(--tone-bg-disabled)] disabled:text-[var(--tone-ink-disabled)]"
          >
            同意并继续
          </button>
          <p className="mt-2 text-center text-xs leading-4 text-fg-faint">
            {canContinue
              ? "可随时在浏览器中清除本机数据"
              : "请先确认以上两项说明"}
          </p>
        </div>
      </div>
    </div>
  );
}

/** 单条授权项：整行可点，勾选态克制（仅边框与背景变化） */
function ConsentCheck({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-control px-1 py-2.5 transition hover:bg-sunken/50">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={
          "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-[6px] border transition duration-[var(--dur-quick)] " +
          (checked
            ? "border-accent bg-accent text-on-brand"
            : "border-line-strong bg-surface text-transparent")
        }
      >
        <svg
          className="h-3 w-3"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4.5 10.5l3.5 3.5 7.5-7.5" />
        </svg>
      </span>
      <span className="text-sub leading-6 text-fg">{label}</span>
    </label>
  );
}

function PolicyItem({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="text-meta font-semibold text-fg">{title}</p>
      <p className="mt-0.5">{children}</p>
    </div>
  );
}
