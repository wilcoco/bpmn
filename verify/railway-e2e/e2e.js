// 아고라 라이브 실서버 E2E — Chromium 2대로 WebRTC 연결·이슈 전파·지지/반대 반영 검증
const { chromium } = require('playwright-core');
const NodeWS = require('ws');

const BASE = 'https://web-production-75e84.up.railway.app';
const EXEC = '/opt/pw-browsers/chromium';
const SHOT = __dirname + '/shots';
require('fs').mkdirSync(SHOT, { recursive: true });

const ts = Date.now().toString(36);
const nameA = `검증봇A_${ts}`;
const nameB = `검증봇B_${ts}`;
const issueTitle = `E2E검증이슈_${ts}`;
const op1 = `의견1_지지대상_${ts}`;
const op2 = `의견2_반대대상_${ts}`;
const supComment = `지지의견_E2E_${ts}`;
const oppComment = `반대의견_E2E_${ts}`;

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const extra = await fn();
    const ms = Date.now() - t0;
    results.push({ name, ok: true, ms, extra: extra ?? '' });
    console.log(`PASS [${ms}ms] ${name}${extra ? ' — ' + extra : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, extra: e.message.split('\n')[0] });
    console.log(`FAIL ${name} — ${e.message.split('\n')[0]}`);
    throw e;
  }
}

async function launchPeer(label) {
  const browser = await chromium.launch({
    executablePath: EXEC,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'ko-KR' });
  const page = await context.newPage();
  page.__prompt = '';
  page.on('dialog', async (d) => {
    if (d.type() === 'prompt') await d.accept(page.__prompt);
    else await d.accept();
  });
  // 샌드박스 게이트웨이가 Chromium의 WS 업그레이드만 502로 차단하므로,
  // 브라우저의 /signal WebSocket을 node의 정상 WS 연결로 릴레이한다.
  // (신호 메시지는 변형 없이 실서버를 그대로 통과)
  await page.routeWebSocket('**/signal', (route) => {
    const remote = new NodeWS(`${BASE.replace('https', 'wss')}/signal`);
    const queue = [];
    let open = false;
    remote.on('open', () => { open = true; for (const m of queue) remote.send(m); queue.length = 0; });
    remote.on('message', (data) => { try { route.send(data.toString()); } catch {} });
    remote.on('close', () => { try { route.close(); } catch {} });
    remote.on('error', (e) => { console.log(`  [${label} ws-bridge error] ${e.message}`); try { route.close(); } catch {} });
    route.onMessage((message) => { if (open) remote.send(message); else queue.push(message); });
    route.onClose(() => { try { remote.close(); } catch {} });
  });
  page.on('pageerror', (e) => console.log(`  [${label} pageerror] ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [${label} console.error] ${m.text().slice(0, 160)}`); });
  return { browser, page, label };
}

(async () => {
  const A = await launchPeer('A');
  const B = await launchPeer('B');
  const shot = async (n) => {
    await A.page.screenshot({ path: `${SHOT}/${n}-A.png`, fullPage: true });
    await B.page.screenshot({ path: `${SHOT}/${n}-B.png`, fullPage: true });
  };

  try {
    await step('1. 브라우저 A 참여 (지갑 생성·메시 접속)', async () => {
      await A.page.goto(`${BASE}/app?name=${encodeURIComponent(nameA)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await A.page.waitForFunction((n) => document.querySelector('#my-info')?.textContent.includes(n), nameA, { timeout: 30000 });
      return await A.page.locator('#my-info').textContent();
    });

    await step('2. 브라우저 B 참여', async () => {
      await B.page.goto(`${BASE}/app?name=${encodeURIComponent(nameB)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await B.page.waitForFunction((n) => document.querySelector('#my-info')?.textContent.includes(n), nameB, { timeout: 30000 });
      return await B.page.locator('#my-info').textContent();
    });

    await step('3. WebRTC 직접 연결 (A↔B 데이터채널 + hello 교환)', async () => {
      const connected = (n) => document.querySelector('#net-status')?.textContent.includes('직접 연결됨')
        && document.querySelector('#peers-list')?.textContent.includes(n);
      await A.page.waitForFunction(connected, nameB, { timeout: 90000 });
      await B.page.waitForFunction(connected, nameA, { timeout: 90000 });
      const a = await A.page.locator('#net-status').textContent();
      const b = await B.page.locator('#net-status').textContent();
      return `A:"${a}" / B:"${b}"`;
    });
    await shot('3-webrtc');

    await step('4. A가 새 이슈 공표', async () => {
      await A.page.fill('#announce-title', issueTitle);
      await A.page.fill('#announce-desc', 'E2E 자동 검증용 이슈입니다');
      await A.page.click('#announce-form button[type=submit]');
      await A.page.waitForFunction((t) => document.querySelector('#catalog-list')?.textContent.includes(t), issueTitle, { timeout: 15000 });
    });

    await step('5. 이슈가 B로 전파 (가십)', async () => {
      await B.page.waitForFunction((t) => document.querySelector('#catalog-list')?.textContent.includes(t), issueTitle, { timeout: 30000 });
    });

    await step('6. A가 의견 2건 제안', async () => {
      for (const t of [op1, op2]) {
        await A.page.fill('#propose-title', t);
        await A.page.click('#propose-form button[type=submit]');
        await A.page.waitForFunction((x) => document.querySelector('#opinions')?.textContent.includes(x), t, { timeout: 15000 });
      }
    });

    await step('7. B가 이슈 구독 → 의견 동기화 수신', async () => {
      await B.page.click(`.catalog-item:has-text("${issueTitle}") [data-follow]`);
      await B.page.waitForFunction(
        ([x, y]) => { const el = document.querySelector('#opinions'); return el?.textContent.includes(x) && el?.textContent.includes(y); },
        [op1, op2], { timeout: 30000 }
      );
    });
    await shot('7-synced');

    await step('8. B가 의견1에 지지 + 지지의견 첨부', async () => {
      B.page.__prompt = supComment;
      await B.page.click(`article.opinion:has-text("${op1}") [data-sup]`);
      await B.page.waitForFunction(
        (x) => [...document.querySelectorAll('article.opinion')].some((a) => a.textContent.includes(x) && a.textContent.includes('지지 중')),
        op1, { timeout: 15000 }
      );
    });

    await step('9. B가 의견2에 반대 + 반대의견 첨부', async () => {
      B.page.__prompt = oppComment;
      await B.page.click(`article.opinion:has-text("${op2}") [data-opp]`);
      await B.page.waitForFunction(
        (x) => [...document.querySelectorAll('article.opinion')].some((a) => a.textContent.includes(x) && a.textContent.includes('반대 중')),
        op2, { timeout: 15000 }
      );
    });

    await step('10. A 화면에 지지 반영 (의견1: 지지 2명 + 코멘트)', async () => {
      await A.page.waitForFunction(
        ([t, c]) => [...document.querySelectorAll('article.opinion')].some((a) => a.textContent.includes(t) && a.textContent.includes('지지 2명') && a.textContent.includes(c)),
        [op1, supComment], { timeout: 30000 }
      );
      const meta = await A.page.locator(`article.opinion:has-text("${op1}") .op-meta`).last().textContent();
      return meta.trim().replace(/\s+/g, ' ');
    });

    await step('11. A 화면에 반대 반영 (의견2: 반대 1명 + 코멘트)', async () => {
      await A.page.waitForFunction(
        ([t, c]) => [...document.querySelectorAll('article.opinion')].some((a) => a.textContent.includes(t) && a.textContent.includes('반대 1명') && a.textContent.includes(c)),
        [op2, oppComment], { timeout: 30000 }
      );
      const meta = await A.page.locator(`article.opinion:has-text("${op2}") .op-meta`).last().textContent();
      return meta.trim().replace(/\s+/g, ' ');
    });
    await shot('11-final');
  } catch (e) {
    await shot('fail').catch(() => {});
  } finally {
    console.log('\n=== SUMMARY ===');
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}\t${r.ms}ms\t${r.name}\t${r.extra}`);
    await A.browser.close().catch(() => {});
    await B.browser.close().catch(() => {});
    process.exit(results.every((r) => r.ok) && results.length >= 11 ? 0 : 1);
  }
})();
