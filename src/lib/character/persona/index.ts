/**
 * Persona Engine 入口（Phase 2）。
 *
 * - `types`   SYSTEM/CHARACTER/SESSION/USER 四层、用户覆盖与装配结果
 * - `resolve` 默认值 → 角色设定 → 用户覆盖的优先级解析（personaVersion 守卫）
 * - `compose` 复用现有 skills 段，生成可测试的四层提示词
 * - `store`   用户覆盖的 localStorage 读写
 */

export * from "./types";
export * from "./resolve";
export * from "./compose";
export * from "./store";
