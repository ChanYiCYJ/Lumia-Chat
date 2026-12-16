/**
 * Character Engine 宿主侧入口（Phase 1）。
 *
 * - `types`   schema v1 的宿主镜像类型（与 @lumia/core 对齐，待 core 可公开消费后替换为 import type）；
 * - `migrate` 旧 Live2D 数据 → 统一角色模型的纯函数；
 * - `store`   localStorage 读写、幂等迁移与回滚。
 *
 * 本模块不渲染 UI、不接管 Live2D 运行时、不改会话消息。
 */

export * from "./types";
export * from "./migrate";
export * from "./store";
