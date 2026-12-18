import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { BrowserManager } from './browserManager.js';
import { GeminiTaskRunner } from './geminiTask.js';
import { applyPatchToFile } from './patcher.js';

const browserManager = new BrowserManager();
const taskRunner = new GeminiTaskRunner(browserManager);

const server = new Server(
  {
    name: 'gemini-subagent-mcp',
    version: '2.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'ask_gemini_architect',
        description:
          '将精简后的开发任务上下文发送给网页端 Gemini 任务端，支持最多 3 路并发标签页、<=45KB 源码自动内联防丢附件、防御性拒答自动中性改写重试、多项目 session_url 隔离与长思考超时保护。',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: '精简后的任务上下文（目标、相对路径、关键代码或报错）。',
            },
            model: {
              type: 'string',
              description: '选填：指定网页任务端切换的模型名称（如 Pro、Thinking、Flash）。',
            },
            session_url: {
              type: 'string',
              description: '选填：指定专属 Gemini 对话链接，用于多项目上下文隔离。',
            },
            context_paths: {
              type: 'array',
              items: { type: 'string' },
              description: '选填：需要自动打包并作为内联/附件送达的本地文件列表（建议 1~4 个强相关文件）。',
            },
            reset_session: {
              type: 'boolean',
              description: '选填：为 true 时强制开启新对话并返回新的 session_url。',
            },
            job_id: {
              type: 'string',
              description: '选填：当上一轮返回 status="in_progress" 时传入该 job_id 无缝续等后台正在生成的任务（无需再传 prompt）。',
            },
          },
          required: [],
        },
      },
      {
        name: 'apply_patch',
        description:
          '大文件确定性精准替换工具。支持一个或多个 <<<<<<< SEARCH / ======= / >>>>>>> REPLACE 替换块（含空替换删除代码与行尾空白容错兜底），严格校验每块唯一命中并保留原文件换行符。',
        inputSchema: {
          type: 'object',
          properties: {
            file_path: {
              type: 'string',
              description: '目标文件的绝对路径。',
            },
            patch: {
              type: 'string',
              description: '包含一个或多个 <<<<<<< SEARCH / ======= / >>>>>>> REPLACE 的替换块文本。',
            },
          },
          required: ['file_path', 'patch'],
        },
      },
    ],
  };
});

function normalizeToolArgs(raw) {
  let obj = raw;
  for (let depth = 0; depth < 3; depth++) {
    if (typeof obj === 'string') {
      try {
        obj = JSON.parse(obj);
      } catch {
        break;
      }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) break;
    // 自动解包 flash_lite 常见的 call_mcp_tool 双重嵌套（{ Arguments: "{...}", ServerName, ToolName }）
    const nested = obj.Arguments ?? obj.arguments ?? obj.args;
    if (nested !== undefined && obj.prompt === undefined && obj.Prompt === undefined && obj.file_path === undefined) {
      obj = nested;
      continue;
    }
    break;
  }
  if (!obj || typeof obj !== 'object') return {};
  // 键名大小写容错（如 Prompt -> prompt, FilePath -> file_path）
  const out = { ...obj };
  for (const [k, v] of Object.entries(obj)) {
    const lk = k.toLowerCase();
    if (out[lk] === undefined) out[lk] = v;
  }
  return out;
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name } = request.params;
  const args = normalizeToolArgs(request.params.arguments);

  if (name === 'ask_gemini_architect') {
    try {
      const jobId = args?.job_id ? String(args.job_id).trim() : '';
      const promptText = String(args?.prompt ?? '').trim();
      if (!jobId && !promptText) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'ask_gemini_architect 参数错误: prompt 与 job_id 不能同时为空（请直接传入扁平 JSON：{"prompt": "..."} 或 {"job_id": "..."}）。',
            },
          ],
        };
      }
      const result = await taskRunner.runTask({
        prompt: promptText,
        model: args?.model ? String(args.model) : undefined,
        session_url: args?.session_url ? String(args.session_url) : undefined,
        context_paths: Array.isArray(args?.context_paths) ? args.context_paths.map(String) : undefined,
        reset_session: Boolean(args?.reset_session),
        job_id: jobId || undefined,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `ask_gemini_architect 执行失败: ${err?.message || String(err)}`,
          },
        ],
      };
    }
  }

  if (name === 'apply_patch') {
    try {
      const result = await applyPatchToFile(String(args?.file_path ?? ''), String(args?.patch ?? ''));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `apply_patch 执行失败: ${err?.message || String(err)}`,
          },
        ],
      };
    }
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `未知工具: ${name}` }],
  };
});

let shuttingDown = false;
async function gracefulShutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[gemini-subagent] 收到退出信号 (${reason})，正在优雅关闭浏览器以防残留锁文件...`);
  try {
    await browserManager.closeAndClean();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.stdin.on('close', () => gracefulShutdown('stdin-close'));

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[gemini-subagent] MCP v2.0 服务已通过 stdio 启动（支持 3 路并发标签页）');
}

main().catch((err) => {
  console.error('[gemini-subagent] 服务启动失败:', err);
  process.exit(1);
});
