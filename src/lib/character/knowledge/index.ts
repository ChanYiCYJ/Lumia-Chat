/**
 * Character Knowledge Engine 入口（Phase 2）。
 *
 * - `types`    三层知识模型（L1 Profile / L2 Lore / L3 World）与来源/可见性
 * - `store`    `character_knowledge` 的宿主读写与知识版本递增
 * - `derive`   CharacterRecord → 三层知识的纯映射（复用 Phase 1 数据）
 * - `boundary` 把知识压缩成可注入 CHARACTER 段的“知识边界”
 * - `semantic` 可插拔语义检索扩展点（默认关闭）
 * - `query`    统一检索 API：角色限定、来源/权限、同名消歧、跨角色关系
 */

export * from "./types";
export * from "./store";
export * from "./derive";
export * from "./boundary";
export * from "./semantic";
export * from "./query";
