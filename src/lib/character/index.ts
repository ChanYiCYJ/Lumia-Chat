/**
 * Character Engine 宿主侧入口（Phase 1 数据层 + Phase 2 Persona/Knowledge）。
 *
 * - `types`     schema v1 的宿主镜像类型（与 @lumia/core 对齐，待 core 可公开消费后替换为 import type）；
 * - `migrate`   旧 Live2D 数据 → 统一角色模型的纯函数；
 * - `store`     localStorage 读写、幂等迁移与回滚；
 * - `persona`   Phase 2 Persona Engine（四层提示词装配 + 用户覆盖）；
 * - `knowledge` Phase 2 Character Knowledge Engine（L1/L2/L3 + 统一检索）；
 * - `session` / `memory` Phase 3 会话角色状态与关系记忆（Agent 工具使用）；
 * - `runtime`   Phase 4 会话 runtime、切换事务、模型准备端口与会话恢复；
 * - `expression` Phase 5 结构化情绪事件、每模型 Expression/Motion 映射与 Live2D 适配；
 * - `interaction` 对话期角色交互状态层（idle/listening/thinking/searching/retrieving/tool_executing/speaking/success/error）；
 * - `studio`    Phase 6a 角色 Studio 数据/服务层（CRUD、包、版本、AI 草稿、资源）；
 * - `voice`     Phase 7a Voice Engine 合同、状态机、字幕与口型适配；
 * - `gallery`   Character Gallery 的条目合并与收藏/最近使用本地偏好；
 * - `modelRef`   CharacterModelRef 与 Live2D 加载名之间的纯映射。
 *
 * 本模块不渲染 UI、不接管 Live2D 运行时、不改会话消息。
 */

export * from "./types";
export * from "./migrate";
export * from "./store";
export * from "./gallery";
export * from "./modelRef";
export * from "./persona";
export * from "./knowledge";
export * from "./session";
export * from "./memory";
export * from "./runtime";
export * from "./expression";
export * from "./interaction";
export * from "./studio";
export * from "./voice";
