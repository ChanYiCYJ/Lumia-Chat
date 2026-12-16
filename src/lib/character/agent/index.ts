/**
 * Character Agent Integration 入口（Phase 3）。
 *
 * - `types`   错误码 / 候选 / 日志结构
 * - `intent`  纯意图识别（只建议工具，不执行）
 * - `service` 角色解析、切换、读取、关系记忆写入
 * - `tools`   八个 AgentTool 声明与统一错误/日志包装
 * - `log`     内存执行日志
 */

export * from "./types";
export * from "./intent";
export * from "./service";
export * from "./tools";
export * from "./log";
