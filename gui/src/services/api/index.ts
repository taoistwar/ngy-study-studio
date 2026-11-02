/**
 * 前端请求层统一出口。
 *
 * 原来集中在单文件 `api.ts`（2300+ 行），现按域拆成同目录下的小模块，
 * 对外仍从 `@/services/api` 导入：
 *
 * - `client`：axios 实例、鉴权拦截器、401 回调、统一错误处理
 * - `files` / `asr` / `streamingAsr` / `tts` / `ttsRecords` / `llm`
 * - `courses` / `lessons` / `convertProjects` / `interpretation`
 * - `auth` / `prompts` / `history` / `help` / `merge`
 * - `offlineTasks` / `settings` / `polling`
 */

export * from "./client";
export * from "./files";
export * from "./asr";
export * from "./streamingAsr";
export * from "./tts";
export * from "./ttsRecords";
export * from "./llm";
export * from "./courses";
export * from "./polling";
export * from "./lessons";
export * from "./convertProjects";
export * from "./interpretation";
export * from "./auth";
export * from "./prompts";
export * from "./history";
export * from "./help";
export * from "./merge";
export * from "./offlineTasks";
export * from "./settings";
export { default } from "./client";
