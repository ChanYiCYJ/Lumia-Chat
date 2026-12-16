/**
 * Character Session Runtime 入口（Phase 4）。
 *
 * - `types`       每会话 runtime state、事务阶段/失败码、可注入端口
 * - `state`       runtime 存储、legacy 迁移、关系记忆快照、会话恢复
 * - `transaction` 切换事务状态机（含竞态 ticket 与回滚）
 * - `defaultPorts` 默认解析/校验/人格构建/模型准备（模型加载器可注入）
 */

export * from "./types";
export * from "./state";
export * from "./transaction";
export * from "./defaultPorts";
