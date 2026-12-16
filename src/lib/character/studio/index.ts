/**
 * Character Studio · 数据与服务层入口（Phase 6a）
 *
 * - `service` CRUD / 版本回滚 / 资源绑定
 * - `package` 角色包导入导出、schema 与资源校验
 * - `ai`      AI 草稿（未确认不落库）
 * - `resources` 资源清单、路径可信性与存在性检查
 */

export * from "./types";
export * from "./service";
export * from "./package";
export * from "./ai";
export * from "./resources";
export { CHARACTER_STUDIO_VERSIONS_KEY } from "./store";
