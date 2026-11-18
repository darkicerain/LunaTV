/* eslint-disable no-console */
/**
 * P6 冒烟：用户记录本地 ID 双写 + 聚合读 API
 * 需要 dev server 以 CATALOG_USER_RECORDS_LOCAL_ID=1 启动才能验证双写；
 * 脚本会先探测开关状态，未开启时只验证 503 降级路径。
 */
const BASE = process.env.SMOKE_BASE || 'http://localhost:3000';
const USER = process.env.SMOKE_USER || 'admin';
const PASS = process.env.SMOKE_PASS || 'b3oUEVkiyXvQ8xOjL5gd';

async function login() {
  const r = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS })
  });
  if (r.status !== 200) throw new Error('login failed: ' + r.status);
  return r.headers.get('set-cookie').split(';')[0];
}

let cookie = '';

async function get(path) {
  const r = await fetch(BASE + path, { headers: { cookie } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

(async () => {
  cookie = await login();

  // 1. 开关状态
  const stats = await get('/api/catalog/stats');
  if (stats.status !== 200) throw new Error('stats failed: ' + stats.status);
  const localId = !!stats.body.flags?.userRecordsLocalId;
  console.log('userRecordsLocalId =', localId);

  // 2. 写播放记录（旧接口，触发双写）
  const pr = await post('/api/playrecords', {
    key: 'p6smoke+P6SMOKE001',
    record: {
      title: 'P6双写冒烟片',
      source_name: 'p6smoke',
      cover: 'https://example.com/cover.jpg',
      year: '2026',
      index: 2,
      total_episodes: 8,
      play_time: 300,
      total_time: 1200,
      save_time: Date.now(),
      search_title: 'P6双写冒烟片'
    }
  });
  if (pr.status !== 200) throw new Error('playrecords POST failed: ' + pr.status + ' ' + JSON.stringify(pr.body));
  console.log('playrecords POST -> 200');

  // 3. 聚合读 API
  const rec = await get('/api/catalog/records?kind=playrecord');
  if (!localId) {
    if (rec.status !== 503) throw new Error('expected 503 when switch off, got ' + rec.status);
    console.log('records API 503 fallback OK (switch off)');
  } else {
    if (rec.status !== 200) throw new Error('records API failed: ' + rec.status);
    const entry = Object.values(rec.body.records).find((r) => r.title === 'P6双写冒烟片');
    if (!entry) throw new Error('dual-written record not found in records API');
    if (!entry.cluster_id || !entry.key) throw new Error('missing cluster_id/key in response');
    console.log('records API OK: cluster_id =', entry.cluster_id, 'key =', entry.key);

    // 4. 删除旧接口记录 → 双写删除
    const del = await fetch(BASE + '/api/playrecords?key=' + encodeURIComponent('p6smoke+P6SMOKE001'), {
      method: 'DELETE',
      headers: { cookie }
    });
    if (del.status !== 200) throw new Error('delete failed: ' + del.status);
    await new Promise((s) => setTimeout(s, 1500)); // 等 fire-and-forget 完成
    const after = await get('/api/catalog/records?kind=playrecord');
    const gone = !Object.values(after.body.records).some((r) => r.title === 'P6双写冒烟片');
    if (!gone) throw new Error('record still present after delete');
    console.log('delete dual-write OK: record removed from records API');
  }

  console.log('P6 SMOKE PASS');
})().catch((e) => {
  console.error('P6 SMOKE FAIL:', e);
  process.exit(1);
});
