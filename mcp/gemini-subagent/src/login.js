import { BrowserManager } from './browserManager.js';

async function main() {
  console.error('[gemini-subagent] 正在启动独立浏览器窗口，请手动登录 Google 账号...');
  const manager = new BrowserManager();
  try {
    const page = await manager.launch({ headless: false });
    await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.error('[gemini-subagent] 登录完成后，请直接关闭浏览器窗口即可保存登录态。');
    await new Promise((resolve) => {
      if (!manager.context) return resolve();
      manager.context.on('close', resolve);
    });
    console.error('[gemini-subagent] 登录窗口已关闭，Profile 已保存。');
  } catch (err) {
    console.error('[gemini-subagent] 登录脚本出错:', err.message);
    process.exit(1);
  }
}

main();
