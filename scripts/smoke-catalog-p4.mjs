/* eslint-disable no-console */
/**
 * P4 冒烟：审核队列 API / merge 审计 / sync 状态
 * 前置：需要管理员账号（默认 admin）。
 */
const BASE = process.env.BASE || 'http://localhost:3000';
const USER = process.env.SMOKE_USER || 'admin';
const PASS = process.env.SMOKE_PASS || 'b3oUEVkiyXvQ8xOjL5gd';

async function login() {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS })
  });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  return res.headers.get('set-cookie').split(';')[0];
}

async function req(method, path, cookie, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  console.log(`\n== ${method} ${path} -> ${res.status}`);
  console.log(text.slice(0, 800));
  try { return JSON.parse(text); } catch { return null; }
}

(async () => {
  const cookie = await login();
  console.log('login ok');

  // 制造一条中置信度审核候选（同标题、年份差 2）
  await req('POST', '/api/catalog/ingest', cookie, {
    items: [
      { sourceKey: 'smokeP4a', vodId: 'p4-1', title: 'P4审核作品', year: '2018', typeName: '国产动漫', episodeGroupCount: 12 },
      { sourceKey: 'smokeP4b', vodId: 'p4-2', title: 'P4审核作品', year: '2020', episodeGroupCount: 12 }
    ]
  });

  // 1) 审核队列读取
  const rv = await req('GET', '/api/catalog/review?status=pending', cookie);
  const item = (rv?.items || []).find((i) => i.left?.canonical_title === 'P4审核作品' || i.right?.canonical_title === 'P4审核作品');
  if (!item) throw new Error('no review item for P4审核作品（可能打分未入队）');
  console.log('review item:', item.review_id, item.kind, item.left_cluster, '->', item.right_cluster);

  // 2) 批准合并 → mergeClusters 生效
  const ap = await req('POST', '/api/catalog/review', cookie, { reviewId: item.review_id, decision: 'approve' });
  if (!ap.ok) throw new Error('approve failed: ' + ap.error);

  // 3) merge 审计列表 + 撤销
  const logs = await req('GET', '/api/catalog/merge/undo', cookie);
  const log = (logs?.logs || []).find((l) => l.from_id === item.right_cluster);
  if (!log) throw new Error('merge log not found');
  const undo = await req('POST', '/api/catalog/merge/undo', cookie, { logId: log.log_id });
  if (!undo.ok) throw new Error('undo failed: ' + undo.error);

  // 4) sync 状态（未启动也应为 200）
  const st = await req('GET', '/api/catalog/sync/status', cookie);
  if (!st || st.error) throw new Error('sync status failed');

  console.log('\nP4 SMOKE OK');
})().catch((e) => {
  console.error('SMOKE FAIL:', e);
  process.exit(1);
});
