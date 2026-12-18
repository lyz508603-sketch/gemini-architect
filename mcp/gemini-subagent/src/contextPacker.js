import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_SINGLE_FILE_BYTES = 200 * 1024; // 200KB
const MAX_TOTAL_BYTES = 1.5 * 1024 * 1024; // 1.5MB

// 硬编码强制排除的目录名
const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '__pycache__',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  'coverage',
]);

// 硬编码强制排除的文件名或锁文件
const EXCLUDED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'pnpm-lock.json',
]);

// 硬编码强制排除的敏感/二进制/多媒体后缀
const EXCLUDED_EXTS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.crt', '.cer',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.obj', '.o', '.a',
  '.zip', '.tar', '.gz', '.7z', '.rar',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg',
  '.mp4', '.mkv', '.avi', '.mov', '.mp3', '.wav', '.flac', '.ogg',
  '.pdf', '.docx', '.xlsx', '.pptx', '.db', '.sqlite', '.sqlite3',
  '.pyc', '.pyo', '.wasm',
]);

function isExcludedName(name) {
  const lower = name.toLowerCase();
  if (lower.startsWith('.env')) return true;
  if (EXCLUDED_FILES.has(lower)) return true;
  if (lower.includes('secret') || lower.includes('credential') || lower.includes('id_rsa')) {
    return true;
  }
  const ext = path.extname(lower);
  if (EXCLUDED_EXTS.has(ext)) return true;
  return false;
}

function isLikelyBinary(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function loadGitignoreRules(rootDir) {
  try {
    const raw = await fs.readFile(path.join(rootDir, '.gitignore'), 'utf8');
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  } catch {
    return [];
  }
}

function matchesGitignore(relPath, rules) {
  const normalized = relPath.replace(/\\/g, '/');
  for (const rule of rules) {
    const clean = rule.replace(/^\//, '').replace(/\/$/, '');
    if (!clean) continue;
    if (normalized === clean || normalized.startsWith(`${clean}/`) || normalized.includes(`/${clean}/`)) {
      return true;
    }
    if (clean.startsWith('*.') && normalized.endsWith(clean.slice(1))) {
      return true;
    }
  }
  return false;
}

async function collectFiles(targetPath, rootDir, gitignoreRules, results) {
  let stat;
  try {
    stat = await fs.stat(targetPath);
  } catch {
    return;
  }

  const baseName = path.basename(targetPath);
  const relPath = path.relative(rootDir, targetPath) || baseName;

  if (stat.isDirectory()) {
    if (EXCLUDED_DIRS.has(baseName) || matchesGitignore(relPath, gitignoreRules)) {
      return;
    }
    const entries = await fs.readdir(targetPath, { withFileTypes: true });
    for (const entry of entries) {
      await collectFiles(path.join(targetPath, entry.name), rootDir, gitignoreRules, results);
    }
    return;
  }

  if (!stat.isFile()) return;
  if (isExcludedName(baseName) || matchesGitignore(relPath, gitignoreRules)) return;
  if (stat.size > MAX_SINGLE_FILE_BYTES) return;

  const buf = await fs.readFile(targetPath);
  if (isLikelyBinary(buf)) return;

  results.push({
    relPath: relPath.replace(/\\/g, '/'),
    content: buf.toString('utf8'),
  });
}

/**
 * 将 context_paths 打包为单个临时 context.txt，返回文件路径与统计信息
 */
export async function packContextFiles(contextPaths, tempFilePath) {
  if (!Array.isArray(contextPaths) || contextPaths.length === 0) {
    return null;
  }

  const collected = [];
  for (const p of contextPaths) {
    const abs = path.resolve(p);
    const rootDir = path.dirname(abs);
    const rules = await loadGitignoreRules(rootDir);
    await collectFiles(abs, rootDir, rules, collected);
  }

  if (collected.length === 0) {
    throw new Error('context_paths 未匹配到任何有效的文本源码文件（可能均被过滤或超出单文件 200KB 限制）。');
  }

  const chunks = [];
  let totalBytes = 0;
  for (const item of collected) {
    const block = `===== FILE: ${item.relPath} =====\n${item.content}\n\n`;
    const blockBytes = Buffer.byteLength(block, 'utf8');
    if (totalBytes + blockBytes > MAX_TOTAL_BYTES) {
      throw new Error(
        `打包体积超过 1.5MB 上限（当前已累计 ${(totalBytes / 1024 / 1024).toFixed(2)}MB），请缩小 context_paths 范围后重试。`
      );
    }
    chunks.push(block);
    totalBytes += blockBytes;
  }

  await fs.mkdir(path.dirname(tempFilePath), { recursive: true });
  await fs.writeFile(tempFilePath, chunks.join(''), 'utf8');

  return {
    filePath: tempFilePath,
    fileCount: collected.length,
    totalBytes,
  };
}
