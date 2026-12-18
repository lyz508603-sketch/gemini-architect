import fs from 'node:fs/promises';

// 行首锚定，兼容空 REPLACE（删除代码）以及行尾多余空格
const BLOCK_REGEX = /^<<<<<<< SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)^>>>>>>> REPLACE[ \t]*$/gm;

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

/**
 * 忽略行尾空白的唯一行块定位兜底（仅当精确字面匹配失败时触发）
 */
function findTrimEndLineMatches(content, searchBlock) {
  const contentLines = content.split('\n');
  const searchLines = searchBlock.split('\n');
  const m = searchLines.length;
  if (m === 0 || m > contentLines.length) return [];

  const targetTrimmed = searchLines.map((l) => l.trimEnd());
  const hits = [];

  for (let i = 0; i <= contentLines.length - m; i++) {
    let ok = true;
    for (let j = 0; j < m; j++) {
      if (contentLines[i + j].trimEnd() !== targetTrimmed[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      hits.push({ startLine: i, endLine: i + m });
    }
  }
  return hits;
}

/**
 * 大文件确定性精准替换（v2）：
 * - 统一为 \n 匹配，写回时还原原文件换行符（\r\n 或 \n）
 * - 支持空 REPLACE 块（用于精准删除代码）
 * - 优先精确字面唯一命中；未命中时允许忽略行尾空白唯一命中兜底，绝不模糊乱改
 */
export async function applyPatchToFile(filePath, patchText) {
  const rawContent = await fs.readFile(filePath, 'utf8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  let normalizedContent = rawContent.replace(/\r\n/g, '\n');

  const blocks = [];
  let match;
  BLOCK_REGEX.lastIndex = 0;
  while ((match = BLOCK_REGEX.exec(patchText)) !== null) {
    const search = match[1].replace(/\r\n/g, '\n');
    let replace = match[2].replace(/\r\n/g, '\n');
    // 剔除紧贴 >>>>>>> REPLACE 之前的单个分隔换行（若为空替换块则保持空串 ""）
    if (replace.endsWith('\n')) {
      replace = replace.slice(0, -1);
    }
    blocks.push({ search, replace });
  }

  if (blocks.length === 0) {
    throw new Error('未解析到有效的 <<<<<<< SEARCH / ======= / >>>>>>> REPLACE 替换块。');
  }

  // 第一阶段：全量预校验（模拟顺序应用，保证任一块失败则原文件零改动）
  let working = normalizedContent;
  let fuzzyUsed = 0;

  for (let i = 0; i < blocks.length; i++) {
    const { search, replace } = blocks[i];
    const exactCount = countOccurrences(working, search);
    if (exactCount === 1) {
      if (replace === '') {
        const idx = working.indexOf(search);
        const atLineStart = idx === 0 || working[idx - 1] === '\n';
        const hasTrailNl = working[idx + search.length] === '\n';
        if (atLineStart && hasTrailNl) {
          working = working.slice(0, idx) + working.slice(idx + search.length + 1);
        } else {
          working = working.slice(0, idx) + working.slice(idx + search.length);
        }
      } else {
        working = working.replace(search, () => replace);
      }
      continue;
    }
    if (exactCount > 1) {
      throw new Error(
        `第 ${i + 1} 个 SEARCH 块在 ${filePath} 中精确命中了 ${exactCount} 次（不唯一），已拒绝写入。请增加上下 3-5 行唯一上下文。`
      );
    }

    // 精确未命中 -> 行尾空白容错唯一匹配兜底
    const lineHits = findTrimEndLineMatches(working, search);
    if (lineHits.length === 0) {
      throw new Error(`第 ${i + 1} 个 SEARCH 块未在 ${filePath} 中命中，已拒绝写入。请补全更精确的上下文。`);
    }
    if (lineHits.length > 1) {
      throw new Error(
        `第 ${i + 1} 个 SEARCH 块在行尾容错模式下命中了 ${lineHits.length} 次（不唯一），已拒绝写入。请增加唯一上下文。`
      );
    }

    const lines = working.split('\n');
    const hit = lineHits[0];
    const repLines = replace === '' ? [] : replace.split('\n');
    lines.splice(hit.startLine, hit.endLine - hit.startLine, ...repLines);
    working = lines.join('\n');
    fuzzyUsed++;
  }

  const finalContent = eol === '\r\n' ? working.replace(/\n/g, '\r\n') : working;
  await fs.writeFile(filePath, finalContent, 'utf8');

  return {
    filePath,
    appliedBlocks: blocks.length,
    trimEndFallbackBlocks: fuzzyUsed,
    eol: eol === '\r\n' ? 'CRLF' : 'LF',
  };
}
