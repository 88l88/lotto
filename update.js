const TARGET_URL = 'https://lotto.arclink.com.tw/Lottonocheck_m.do?type=9';
const PILIO_URL = 'https://www.pilio.idv.tw/lto539/list.asp';
const URL_9800 = 'http://www.9800.com.tw/';

const GU_TOKEN = process.env.GU_TOKEN;
const TARGET = {
  owner: '88l88',
  repo: 'lotto',
  path: 'dd.js',
};

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, retries = 3, delayMs = 1500) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      lastErr = err;
      if (i < retries - 1) await sleep(delayMs * (i + 1));
    }
  }
  throw lastErr;
}

async function getNday() {
  const res = await fetchWithRetry(PILIO_URL);
  const text = await res.text();
  const m = text.match(/Tday\s*=\s*new\s+Date\(["'](\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

async function getDraw() {
  try {
    const res = await fetchWithRetry(TARGET_URL);
    const html = new TextDecoder('big5').decode(await res.arrayBuffer());
    const m = html.match(
      /<td[^>]*>\s*\d{6}\s*<\/td>\s*<td[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2})\s*<\/td>/i
    );
    if (!m) return null;
    const balls = [m[2], m[3], m[4], m[5], m[6]].map((n) => String(n).padStart(2, '0'));
    return { date: m[1], balls };
  } catch (err) {
    console.warn(`getDraw() 失敗: ${err.message}`);
    return null;
  }
}

async function getBalls(targetDate) {
  try {
    const res = await fetchWithRetry(URL_9800);
    const html = await res.text();

    const datePattern = targetDate.replace(/-/g, '[-/]');
    const liMatches = [...html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)];
    const targetLi = liMatches.find((m) => {
      const chunk = m[0];
      return /今彩539/i.test(chunk) && new RegExp(datePattern).test(chunk);
    });

    if (!targetLi) return null;

    const balls = [...targetLi[0].matchAll(/<div[^>]*class=["']?ball_red["']?[^>]*>\s*(\d{1,2})\s*<\/div>/gi)]
      .map((m) => String(m[1]).padStart(2, '0'));

    return balls.length === 5 ? { date: targetDate, balls } : null;
  } catch (err) {
    console.warn(`getBalls() 失敗: ${err.message}`);
    return null;
  }
}

function buildDdContent(oldContent, targetDate, drawResult) {
  let content = oldContent;
  let changed = false;

  const newRow = `['${drawResult.date}',[${drawResult.balls.map((b) => `'${b}'`).join(',')}]]`;
  const hasDate = new RegExp(`\\[\\s*['"]${drawResult.date}['"]\\s*,`).test(content);

  if (!hasDate) {
    const arrMatch = content.match(/var\s+dd\s*=\s*\[/);
    if (!arrMatch) throw new Error('dd.js 找不到 var dd = [');
    const insertPos = arrMatch.index + arrMatch[0].length;
    const rest = content.slice(insertPos).replace(/^\r?\n/, '');
    content = `${content.slice(0, insertPos)}\n${newRow},\n${rest}`;
    changed = true;
  }

  if (targetDate) {
    const ndayRe = /(var\s+Nday\s*=\s*)['"][^'"]*['"]/;
    if (ndayRe.test(content)) {
      const next = content.replace(ndayRe, `$1'${targetDate}'`);
      if (next !== content) {
        content = next;
        changed = true;
      }
    }
  }

  return changed ? content : null;
}

async function syncDdJs(targetDate, drawResult) {
  const apiUrl = `https://api.github.com/repos/${TARGET.owner}/${TARGET.repo}/contents/${TARGET.path}`;
  const getRes = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${GU_TOKEN}`,
      Accept: 'application/vnd.github+json',
    },
  });
  const fileData = await getRes.json();
  if (!getRes.ok || !fileData.content) {
    throw new Error(`讀取 ${TARGET.owner}/${TARGET.repo}/${TARGET.path} 失敗: ${fileData.message || getRes.status}`);
  }

  const oldContent = Buffer.from(fileData.content, 'base64').toString('utf8');
  const nextContent = buildDdContent(oldContent, targetDate, drawResult);
  if (!nextContent) {
    console.log(`${drawResult.date} 已存在且 Nday 無需變更，略過寫入`);
    return;
  }

  const putRes = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GU_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `update dd.js ${drawResult.date}`,
      content: Buffer.from(nextContent, 'utf8').toString('base64'),
      sha: fileData.sha,
    }),
  });

  if (!putRes.ok) {
    const errBody = await putRes.json().catch(() => ({}));
    throw new Error(`寫入 ${TARGET.owner}/${TARGET.repo}/${TARGET.path} 失敗: ${errBody.message || putRes.status}`);
  }

  console.log(`已更新 ${TARGET.owner}/${TARGET.repo}/${TARGET.path} -> ${drawResult.date}, Nday=${targetDate}`);
}

async function main() {
  if (!GU_TOKEN) throw new Error('缺少 GU_TOKEN');

  const nday = await getNday();
  console.log(`Nday=${nday || '(空)'}`);

  let draw = await getDraw();
  if (draw && nday && draw.date !== nday) {
    console.log(`getDraw 抓到 ${draw.date}，與 Nday ${nday} 不符，改試 getBalls`);
    draw = null;
  }

  if (!draw && nday) {
    draw = await getBalls(nday);
  }

  if (!draw) {
    console.log('getDraw() 與 getBalls() 皆失敗或尚未開出，本次不更新');
    return;
  }

  await syncDdJs(nday, draw);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
