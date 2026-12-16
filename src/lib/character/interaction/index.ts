/**
 * Character Interaction State Layer 入口。
 *
 * - `types`      9 个交互状态、结构化事件、快照/转移/日志、可订阅状态机合同
 * - `machine`    事件驱动状态机：并发任务计数、seq/时间乱序防护、取消/超时清理
 * - `sources`    piRunner 回调与插件 tool name → 交互事件（联网/知识库读类归类）
 * - `expression` 交互状态 → Phase 5 expression 事件（缺失降级 idle/neutral）
 */

export * from "./types";
export * from "./machine";
export * from "./sources";
export * from "./expression";
