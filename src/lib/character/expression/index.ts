/**
 * Character Expression Engine 入口（Phase 5）。
 *
 * - `types`   情绪枚举、结构化事件、每模型映射、可注入 runtime 契约
 * - `mapping` emotion→expression/motion 解析与 neutral 降级、事件规则
 * - `engine`  状态机（去重/优先级/pending/tick/失败隔离）
 * - `runtime` no-op 与 Live2D 适配器（宿主注入 setExpression/playMotion）
 */

export * from "./types";
export * from "./mapping";
export * from "./engine";
export * from "./runtime";
