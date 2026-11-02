import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/**
 * 最小质量底线：
 * - 语法错误、未定义变量、重复 case 等真实 bug（eslint recommended）
 * - TS 基础正确性（typescript-eslint recommended）
 * - React Hooks 调用顺序（rules-of-hooks，唯一必须为 error 的 hooks 规则）
 *
 * 刻意不开 / 关掉的规则，都是「存量代码风格噪音」，等专门治理时再逐条打开：
 * - no-unused-vars：tsc 的 noUnusedLocals / noUnusedParameters 已经在管
 * - no-explicit-any：老代码大量 any，不作为门槛
 * - react-hooks/set-state-in-effect、react-hooks/immutability：React Compiler 新规则，
 *   现有页面普遍在 effect 里同步 setState / 先调用后声明的函数，改造面大，先只留告警
 * - react-hooks/exhaustive-deps：只告警，提示遗漏依赖，不阻塞提交
 */
export default tseslint.config(
  {
    ignores: ["dist/**", "dist-electron/**", "release/**", "node_modules/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}", "electron/**/*.ts", "vite.config.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/immutability": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
);
