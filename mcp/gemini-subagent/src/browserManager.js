import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const PROFILE_DIR = path.join(PROJECT_ROOT, 'browser-profile');

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 分钟空闲休眠
export const MAX_CONCURRENT_TABS = 3; // 同一持久化登录态最多 3 个标签页并行干活
const TRACKING_DOMAINS = [
  'play.google.com/log',
  'www.google-analytics.com',
  'analytics.google.com',
  'doubleclick.net',
];

function getProxyConfig() {
  const proxyServer =
    process.env.PROXY_SERVER ||
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.https_proxy ||
    process.env.http_proxy;
  return proxyServer ? { server: proxyServer } : undefined;
}

function buildLaunchArgs(headlessMode) {
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-dev-shm-usage',
  ];
  if (process.env.RENDERER_PROCESS_LIMIT === '1') {
    args.push('--renderer-process-limit=1');
  }
  if (!headlessMode) {
    args.push('--window-position=-32000,-32000');
  }
  return args;
}

export class BrowserManager {
  constructor() {
    this.context = null;
    this.idleTimer = null;
    this.crashed = false;
    this.launchPromise = null;
    this.busyPages = new Set();
    this.boundPages = new WeakSet();
    this.activeSlots = 0; // 同步信号量计数，防止异步竞态击穿并发上限
    this.waiters = [];
  }

  resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.activeSlots > 0 || this.busyPages.size > 0) {
        this.resetIdleTimer();
        return;
      }
      console.error('[gemini-subagent] 30 分钟无调用，触发空闲自动休眠...');
      this.closeAndClean().catch((err) => {
        console.error('[gemini-subagent] 空闲休眠清理异常:', err.message);
      });
    }, IDLE_TIMEOUT_MS);
  }

  async cleanCacheSafe() {
    await new Promise((r) => setTimeout(r, 800));
    const cacheDirs = [
      path.join(PROFILE_DIR, 'Default', 'Cache'),
      path.join(PROFILE_DIR, 'Default', 'Code Cache'),
    ];
    for (const dir of cacheDirs) {
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          console.error(`[gemini-subagent] 跳过缓存目录清理 (${dir}): ${err.code || err.message}`);
        }
      }
    }
  }

  async closeAndClean() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.busyPages.clear();
    if (this.context) {
      try {
        await this.context.close();
      } catch (err) {
        console.error('[gemini-subagent] 关闭浏览器上下文时出错:', err.message);
      }
      this.context = null;
    }
    this.launchPromise = null;
    await this.cleanCacheSafe();
  }

  async launch(options = { headless: true }) {
    await fs.mkdir(PROFILE_DIR, { recursive: true });
    const proxy = getProxyConfig();
    const launchOpts = {
      headless: options.headless,
      ignoreDefaultArgs: ['--enable-automation'],
      args: buildLaunchArgs(options.headless),
      viewport: { width: 1280, height: 900 },
      ...(proxy ? { proxy } : {}),
    };

    try {
      this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
        ...launchOpts,
        channel: 'chrome',
      });
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('ProcessSingleton') || msg.includes('SingletonLock') || msg.includes('in use')) {
        throw new Error(
          '浏览器 Profile 已被占用。若另一个 MCP 服务正在运行，请先关闭旧进程或等待其休眠后再重试。'
        );
      }
      console.error('[gemini-subagent] 本机 Chrome 启动失败，回退到内置 Chromium:', msg);
      this.context = await chromium.launchPersistentContext(PROFILE_DIR, launchOpts);
    }

    this.crashed = false;
    this.context.on('close', () => {
      this.crashed = true;
      this.context = null;
      this.busyPages.clear();
    });

    // 劫持剪贴板写入，避免抢占宿主系统剪贴板
    await this.context.addInitScript(() => {
      window.__copiedText = '';
      const originalClipboard = navigator.clipboard;
      const fakeClipboard = {
        writeText: async (text) => {
          window.__copiedText = String(text ?? '');
        },
        write: async (items) => {
          try {
            for (const item of items) {
              if (item.types && item.types.includes('text/plain')) {
                const blob = await item.getType('text/plain');
                window.__copiedText = await blob.text();
                return;
              }
            }
          } catch {
            // 忽略解析异常，交由上层降级 DOM 提取
          }
        },
        readText: async () => window.__copiedText || '',
      };
      try {
        Object.defineProperty(navigator, 'clipboard', {
          value: fakeClipboard,
          configurable: true,
        });
      } catch {
        if (originalClipboard) {
          originalClipboard.writeText = fakeClipboard.writeText;
          originalClipboard.write = fakeClipboard.write;
        }
      }
    });

    // 拦截图片、音视频与埋点域名省带宽；放行 font 以保证 Material 图标按钮稳定可见！
    await this.context.route('**/*', (route) => {
      const req = route.request();
      const type = req.resourceType();
      const url = req.url();
      if (type === 'image' || type === 'media') {
        return route.abort();
      }
      if (TRACKING_DOMAINS.some((d) => url.includes(d))) {
        return route.abort();
      }
      return route.continue();
    });

    const pages = this.context.pages();
    return pages.length > 0 ? pages[0] : await this.context.newPage();
  }

  async ensureContext() {
    this.resetIdleTimer();
    if (this.context && !this.crashed) return this.context;
    if (!this.launchPromise) {
      this.launchPromise = (async () => {
        await this.closeAndClean();
        await this.launch({ headless: true });
        return this.context;
      })().finally(() => {
        this.launchPromise = null;
      });
    }
    return this.launchPromise;
  }

  _bindPageListenersOnce(page) {
    if (this.boundPages.has(page)) return;
    this.boundPages.add(page);
    page.on('crash', () => {
      console.error('[gemini-subagent] 某个标签页发生崩溃');
      this.busyPages.delete(page);
    });
    page.on('close', () => {
      this.busyPages.delete(page);
    });
  }

  _releaseSlot() {
    this.activeSlots = Math.max(0, this.activeSlots - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  /**
   * 从多标签页并发池租借一个可用 Page（严格同步信号量，绝不超发，绝不撞页）
   */
  async acquirePage(preferredUrl) {
    while (this.activeSlots >= MAX_CONCURRENT_TABS) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    // 同一同步周期立即占槽
    this.activeSlots++;

    try {
      const ctx = await this.ensureContext();
      // 同步筛选并立刻标记占用，绝不在筛选和 add 之间 await
      const openPages = ctx.pages().filter((p) => !p.isClosed() && !this.busyPages.has(p));
      let page = null;
      if (preferredUrl) {
        page = openPages.find((p) => p.url() === preferredUrl) || null;
      }
      if (!page && openPages.length > 0) {
        page = openPages[0];
      }
      if (page) {
        this.busyPages.add(page);
      } else {
        page = await ctx.newPage();
        this.busyPages.add(page);
      }

      this._bindPageListenersOnce(page);
      this.resetIdleTimer();
      return page;
    } catch (err) {
      this._releaseSlot();
      throw err;
    }
  }

  releasePage(page) {
    if (page) {
      this.busyPages.delete(page);
    }
    if (this.context) {
      const idlePages = this.context.pages().filter((p) => !p.isClosed() && !this.busyPages.has(p));
      while (idlePages.length > MAX_CONCURRENT_TABS) {
        const extra = idlePages.pop();
        extra.close().catch(() => {});
      }
    }
    this.resetIdleTimer();
    this._releaseSlot();
  }

  // 向后兼容旧单页接口
  async ensurePage() {
    const ctx = await this.ensureContext();
    const pages = ctx.pages().filter((p) => !p.isClosed());
    return pages.length > 0 ? pages[0] : await ctx.newPage();
  }
}
