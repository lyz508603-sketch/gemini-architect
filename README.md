# gemini-architect v3.0 + gemini-subagent MCP 完整套件

## v3.0 升级亮点（从「为了省而省」升级为「保质保量、按才分工」）
- **哑铃型权重分配（两头留主控，中间做外包）**：
  - **轻量小活**（局部小改、配置/文案微调、简单脚本、明显小 Bug）→ 主控本地秒干，不绕路；
  - **核心动脑**（全局架构与选型、接口/数据结构拍板、核心算法/状态机/安全/并发、跨模块疑难排障与调试、集成审查验收）→ 主控亲自完成，吃透全局上下文与工具链，死保质量；
  - **大体量执行**（边界清晰的独立模块/页面/组件实现、多文件并行铺码、大批量数据/测试/样板/文档生成、明确范围的常规重构）→ `flash_lite` + 网页端 Gemini MCP（写死真 3 路并发铁律：同轮并行调用 2~3 次 `invoke_subagent`，1 独立文件 = 1 独立 `flash_lite` + 独立新会话，严禁打包串行或共享 `session_url`）；
  - **复合大任务** → 混合协同：主控定骨架并亲写核心，同轮同步并发外包 2~3 个独立周边模块及视觉/算力任务，最后主控联调验收。
- **1 秒直觉拍板，大幅减少思考时间与额外消耗**：
  - 废除复杂的 6 维立体打分表与例外博弈条款，改为一眼定档；边界模糊拿不准时默认主控亲干，杜绝内心权衡内耗与多轮返工；
  - 纯本地干活与日常问答静默执行，不再强行刷 `[路由判定]` 标签；仅在发起外包或混合协作时用 1 句话说明分工；
  - `SKILL.md` 从 83 行精炼至 48 行，高密瘦身，同时保留全部防踩坑与真并发硬铁律（派单无需二次读子文档）。
- **全场景通用化 + 1 轮快速止损**：
  - 全面移除游戏专属术语，适用于 Web、后端、脚本自动化、插件、数据分析、游戏与多媒体创作等一切项目；
  - 外包产物出错或偏离需求时，返工上限由 3 轮收紧为 **1 轮**，仍不达标立刻主控接管修完；
  - 底层 `geminiTask.js` 升级**强锁定「任务（Task）」模式**：去除默认底色误判（改为对比「对话 vs 任务」兄弟按钮选中态）、先切模型再锁定 Task、点击后强制二次核验 + 刷页自救 1 次，检测到按钮仍切不进时抛 `TASK_MODE_FAILED` 中止，绝不偷偷落入普通对话模式。
- **多媒体与重算力闭环（全场景通用）**：
  - 通用视觉设计资产默认并发 `browser` 走 Google Flow + 内置绿幕精抠工具 `scripts/chroma_key_crop.py`；纯几何/扁平 UI 控件交 CSS/SVG 秒画；
  - 音视频生成、模型微调与 GPU 重算力批处理走 Colab A100 + Google Drive 双通道闭环（`references/colab-drive.md` + `scripts/make_colab_notebook.py`）。

## 包含内容（已脱敏，不含 browser-profile 登录态与 node_modules）
- `skill/gemini-architect/SKILL.md`：通用多源协作与按才分工主协议 v3.0
- `skill/gemini-architect/references/colab-drive.md`：Colab GPU + Google Drive 双通道闭环手册（按需加载）
- `skill/gemini-architect/scripts/make_colab_notebook.py`：标准化 Colab Notebook 脚手架生成器（零第三方依赖）
- `skill/gemini-architect/scripts/chroma_key_crop.py`：Google Flow 绿幕精抠 + despill + 自动裁紧居中工具（Pillow + numpy）
- `mcp/gemini-subagent/`：本地网页端 Gemini MCP 服务端纯源码
- `tests/redteam_test.mjs`：6 项核心并发/边界/原子回滚自动化红队单测

## 安装与启动
1. 将 `skill/gemini-architect/` 放到工作区 `.agent/skills/gemini-architect/`（或全局 `~/.gemini/config/skills/gemini-architect/`）
2. 在 `mcp/gemini-subagent` 目录执行 `pnpm install`（或 `npm install`），首次运行 `npm run login` 登录网页端 Gemini
3. 在 IDE MCP 配置指向 `node <path>/mcp/gemini-subagent/src/index.js` 并重载 MCP 服务
