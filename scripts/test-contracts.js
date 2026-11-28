'use strict';
/**
 * test-contracts.js — 静态契约与工程一致性检查入口
 *
 * 防止三类高发回归：
 *   1. main 注册的 IPC handler 与 preload 暴露 / renderer 调用脱节
 *   2. index.html 删改元素后渲染层残留死绑定（$() 返回 null 再赋 onclick 会抛）
 *   3. 语法错误、CSS 括号失衡、CSP 被放宽、主题 token 少定义
 *
 * 按领域拆分为 scripts/contracts/*.js；运行：npm test 或 node scripts/test-contracts.js
 */
const { createContractContext } = require('./contracts/ctx');

const ctx = createContractContext();
for (const mod of [
  './contracts/core-ipc-ui',
  './contracts/runtime-and-ops',
  './contracts/kanban-base',
  './contracts/orb-and-rail',
  './contracts/ui-controls-and-build',
  './contracts/kanban-projects',
  './contracts/tools-preview-slash',
]) {
  require(mod)(ctx);
}
ctx.finish();
