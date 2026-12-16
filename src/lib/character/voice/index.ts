/**
 * Character Voice Engine 入口（Phase 7a）。
 *
 * - `types`     voice profile、TtsAdapter、状态机、字幕/口型合同
 * - `profile`   CharacterVoice → voice profile（无 voiceId 返回 null）
 * - `subtitle`  按句切分与播放进度对齐
 * - `runtime`   no-op TTS / Live2D 嘴部 sink
 * - `engine`    idle/synthesizing/playing/paused/ended/failed 状态机
 */

export * from "./types";
export * from "./profile";
export * from "./subtitle";
export * from "./runtime";
export * from "./engine";
