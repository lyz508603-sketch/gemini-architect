import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager, MAX_CONCURRENT_TABS } from 'file:///C:/mcp-servers/gemini-subagent/src/browserManager.js';
import { sanitizePromptForWebGemini, detectDefensiveReply } from 'file:///C:/mcp-servers/gemini-subagent/src/geminiTask.js';
import { applyPatchToFile } from 'file:///C:/mcp-servers/gemini-subagent/src/patcher.js';

// 1. 代码块内外保护测试
const prompt = '严禁直接改 d:\\proj\\src\\a.js\n```js\n// 严禁直接改 d:\\proj\\src\\a.js\nconst p = "d:\\\\proj\\\\src\\\\a.js";\n```\n请强制输出';
const clean = sanitizePromptForWebGemini(prompt, 'inline');
assert.ok(clean.includes('请避免直接改 src/a.js'), '外部盘符与强硬词应清洗');
assert.ok(clean.includes('请请优先输出') || clean.includes('请优先输出'), '外部强硬词应柔化');
assert.ok(clean.includes('// 严禁直接改 d:\\proj\\src\\a.js'), '代码块内部绝对不能被篡改');
assert.ok(clean.includes('const p = "d:\\\\proj\\\\src\\\\a.js";'), '代码块路径字面量必须保留');

// 2. 防御性回复检测 + 正常短回复防误杀
assert.equal(detectDefensiveReply('我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。'), 'refusal');
assert.equal(detectDefensiveReply('Sorry, I cannot fulfill this request as it goes against my safety policy.'), 'refusal');
assert.equal(detectDefensiveReply('由于篇幅限制，这里仅提供核心框架，其余代码请自行补全。'), 'lazy');
assert.equal(detectDefensiveReply('好的，共修改了 3 个文件：a.js、b.js、c.js，全部通过检查。'), null);

// 3. 6 并发协程同时争抢 3 标签槽位 + 零事件监听泄漏压测
const bm = new BrowserManager();
const fakePages = [];
let peak = 0;
let active = 0;
let listenerBinds = 0;
bm.ensureContext = async () => ({
  pages: () => fakePages,
  newPage: async () => {
    await new Promise((r) => setTimeout(r, 15));
    const p = {
      id: fakePages.length,
      isClosed: () => false,
      url: () => 'about:blank',
      on: () => { listenerBinds++; },
      close: async () => {},
    };
    fakePages.push(p);
    return p;
  },
});

await Promise.all(
  Array.from({ length: 6 }, async () => {
    const p = await bm.acquirePage();
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 25));
    active--;
    bm.releasePage(p);
  })
);
assert.equal(peak, MAX_CONCURRENT_TABS, '并发峰值必须严格等于 3');
assert.ok(fakePages.length <= MAX_CONCURRENT_TABS, '创建标签页总数绝不能超 3');
assert.equal(listenerBinds, fakePages.length * 2, '每个 Tab 仅绑定一次 crash+close 监听，零泄漏');
assert.equal(bm.activeSlots, 0, '结束后活跃槽位必须归零');

// 4. 异常失败自动归还槽位（防死锁）
const bmErr = new BrowserManager();
bmErr.ensureContext = async () => { throw new Error('boom'); };
await assert.rejects(() => bmErr.acquirePage(), /boom/);
assert.equal(bmErr.activeSlots, 0, '异常时必须释放槽位防死锁');

// 5. patcher.js：行尾容错 + 删整行无空行残留 + 保留 CRLF + 失败原子回滚
const tmp = path.join(os.tmpdir(), 'redteam_patch_' + Date.now() + '.txt');
const orig = 'line1   \r\nline2\r\nDELETE_ME\r\nline4\r\n';
await fs.writeFile(tmp, orig, 'utf8');

// 原子回滚测试：第 1 块合法、第 2 块不命中 -> 原文件必须一字未改
await assert.rejects(
  () => applyPatchToFile(tmp, '<<<<<<< SEARCH\nline2\n=======\nLINE2\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nNOT_EXIST\n=======\nX\n>>>>>>> REPLACE'),
  /未在.*命中/
);
assert.equal(await fs.readFile(tmp, 'utf8'), orig, '任一块失败必须零写入原子回滚');

// 成功替换测试
const res = await applyPatchToFile(
  tmp,
  '<<<<<<< SEARCH\nline1\nline2\n=======\nline1_new\nline2_new\n>>>>>>> REPLACE\n<<<<<<< SEARCH\nDELETE_ME\n=======\n>>>>>>> REPLACE'
);
assert.equal(res.appliedBlocks, 2);
assert.equal(res.trimEndFallbackBlocks, 1);
assert.equal(res.eol, 'CRLF');
assert.equal(await fs.readFile(tmp, 'utf8'), 'line1_new\r\nline2_new\r\nline4\r\n');
await fs.unlink(tmp);

console.log('ALL_6_REDTEAM_TESTS_PASSED', { peak, tabs: fakePages.length, listenerBinds });
