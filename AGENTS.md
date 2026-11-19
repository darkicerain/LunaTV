# Agent 规则

- 遇到不了解或不确定的知识（库的 API、框架行为、报错含义等），先联网搜索并核实后再动手，不要凭记忆猜测；优先查阅项目内文档（`docs/`、`node_modules/<包>/dist/docs/`）与官方资料。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
