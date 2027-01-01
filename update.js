const TARGET_URL = 'https://lotto.arclink.com.tw/Lottonocheck_m.do?type=9';
const PILIO_URL = 'https://www.pilio.idv.tw/lto539/list.asp';
const URL_9800 = 'http://www.9800.com.tw/';
const SOURCE_DD_URL = 'https://88l88.github.io/lotto/dd.js';

const GU_TOKEN = process.env.GU_TOKEN;
const TARGET = { owner: '88l88', repo: 'lotto', path: 'dd.js' };
const MIRROR = { owner: '8lll8', repo: 'lotto', path: 'dd.js' };
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };

function twTime() {
  return new Date().toLocaleTimeString('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDrawLog(tag, draw) {
  if (!draw) return `${tag}${twTime()}null`;
  const ballsStr = draw.balls.map((b) => `'${b}'`).join(',');
  return `${tag}${twTime()}['${draw.date}',[${ballsStr}]]`;
}

async function fetchText(url, useBig5 = false) {
  const res = await fetch(url, { headers: HEADERS, cache: 'no-store' });
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  if (useBig5) return new TextDecoder('big5').decode(await res.arrayBuffer());
  return await res.text();
}

async function getNday() {
  const text = await fetchText(PILIO_URL);
  const m = text.match(/Tday\s*=\s*new\s+Date\(["'](\d{4})\/(\d{1,2})\/(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

async function getDraw() {
  try {
    const html = await fetchText(TARGET_URL, true);
    const m = html.match(
      /<td[^>]*>\s*\d{6}\s*<\/td>\s*<td[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>/i
    );
    if (!m) return null;
    return { date: m[1], balls: [m[2], m[3], m[4], m[5], m[6]].map((n) => String(n).padStart(2, '0')) };
  } catch (e) {
    console.log('getDraw err:', e.message);
    return null;
  }
}

async function getBalls(targetDate) {
  try {
    const html = await fetchText(URL_9800);
    const datePattern = targetDate.replace(/-/g, '[-/]');
    const li = [...html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)].find(
      (m) => /今彩539/i.test(m[0]) && new RegExp(datePattern).test(m[0])
    );
    if (!li) return null;
    const balls = [...li[0].matchAll(/<div[^>]*class=["']?ball_red["']?[^>]*>\s*(\d{1,2})\s*<\/div>/gi)].map((m) =>
      String(m[1]).padStart(2, '0')
    );
    return balls.length === 5 ? { date: targetDate, balls } : null;
  } catch (e) {
    console.log('getBalls err:', e.message);
    return null;
  }
}

function extractDdArrayBody(jsText) {
  const m = jsText.match(/var\s+dd\s*=\s*\[([\s\S]*?)\n\];/);
  if (!m) throw new Error('找不到 dd = [ ... ]; 區塊');
  return m[1];
}

async function getRepoFile(repoCfg) {
  const apiUrl = `https://api.github.com/repos/${repoCfg.owner}/${repoCfg.repo}/contents/${repoCfg.path}`;
  const res = await fetch(apiUrl, {
    headers: { Authorization: `Bearer ${GU_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  const data = await res.json();
  if (!res.ok || !data.content) throw new Error(`讀檔失敗 (${repoCfg.owner}/${repoCfg.repo}): ${data.message || res.status}`);
  return {
    apiUrl,
    sha: data.sha,
    content: Buffer.from(data.content, 'base64').toString('utf8'),
  };
}

async function putRepoFile(apiUrl, sha, content, message) {
  const res = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GU_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message,
      content: Buffer.from(content, 'utf8').toString('base64'),
      sha,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`寫入失敗: ${err.message || res.status}`);
  }
}

async function syncMirrorDdOnly(sourceContent, drawDate) {
  const sourceBody = extractDdArrayBody(sourceContent);
  const mirrorFile = await getRepoFile(MIRROR);
  const mirrorMatch = mirrorFile.content.match(/(var\s+dd\s*=\s*\[)([\s\S]*?)(\n\];)/);
  if (!mirrorMatch) throw new Error('8lll8/lotto/dd.js 找不到 dd = [ ... ];');

  const nextContent =
    mirrorFile.content.slice(0, mirrorMatch.index) +
    mirrorMatch[1] +
    sourceBody +
    mirrorMatch[3] +
    mirrorFile.content.slice(mirrorMatch.index + mirrorMatch[0].length);

  if (nextContent === mirrorFile.content) {
    console.log('8lll8 dd 陣列已是最新，略過同步');
    return;
  }

  await putRepoFile(mirrorFile.apiUrl, mirrorFile.sha, nextContent, `sync dd array ${drawDate}`);
  console.log('已同步 dd 陣列到 8lll8/lotto/dd.js（保留 Nday）');
}

async function main() {
  if (!GU_TOKEN) throw new Error('缺少 GU_TOKEN');

  const nday = await getNday();
  let sourceTag = 'draw';
  let draw = await getDraw();
  if (!draw && nday) {
    sourceTag = 'balls';
    draw = await getBalls(nday);
  }

  console.log(`nday=${nday} ${formatDrawLog(sourceTag, draw)}`);
  if (!draw) {
    console.log('抓不到開獎號碼，本次不更新');
    return;
  }

  const targetFile = await getRepoFile(TARGET);
  let content = targetFile.content;
  const newRow = `['${draw.date}',[${draw.balls.map((b) => `'${b}'`).join(',')}]]`;
  const alreadyHasRow = new RegExp(`(^|\\r?\\n)\\[\\s*['"]${draw.date}['"]\\s*,`).test(content);

  let changed = false;
  if (!alreadyHasRow) {
    const m = content.match(/var\s+dd\s*=\s*\[/);
    if (!m) throw new Error('找不到 var dd = [');
    const pos = m.index + m[0].length;
    const rest = content.slice(pos).replace(/^\r?\n/, '');
    content = `${content.slice(0, pos)}\n${newRow},\n${rest}`;
    changed = true;
  }
  if (nday && /(var\s+Nday\s*=\s*)['"][^'"]*['"]/.test(content)) {
    const next = content.replace(/(var\s+Nday\s*=\s*)['"][^'"]*['"]/, `$1'${nday}'`);
    if (next !== content) {
      content = next;
      changed = true;
    }
  }

  if (changed) {
    await putRepoFile(targetFile.apiUrl, targetFile.sha, content, `update dd.js ${draw.date}`);
    console.log('寫入成功:', draw.date, 'Nday=', nday);
  } else {
    console.log('88l88 已經是最新，不用寫入');
  }

  let sourceForMirror = content;
  try {
    const pagesText = await fetchText(SOURCE_DD_URL);
    if (/var\s+dd\s*=\s*\[/.test(pagesText)) {
      sourceForMirror = pagesText;
    }
  } catch (e) {
    console.log('讀取 Pages dd.js 失敗，改用剛更新的 88l88 內容同步:', e.message);
  }

  await syncMirrorDdOnly(sourceForMirror, draw.date);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
