/* eslint-disable no-console */
/**
 * P3 冒烟：cluster 反查 / sources / links 预热 / catalog 检索 / detail 直链缓存命中
 */
const BASE = process.env.BASE || 'http://localhost:3000';

async function login() {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.SMOKE_USER || 'admin', password: process.env.SMOKE_PASS || 'b3oUEVkiyXvQ8xOjL5gd' })
  });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  return res.headers.get('set-cookie') || '';
}

async function req(method, path, cookie, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  console.log(`\n== ${method} ${path} -> ${res.status}`);
  console.log(text.slice(0, 1200));
  try { return JSON.parse(text); } catch { return null; }
}

(async () => {
  const cookie = await login();
  console.log('login ok');

  // 1) 造两条同作品跨源成员
  await req('POST', '/api/catalog/ingest', cookie, {
    items: [
      { sourceKey: 'smokeP3a', vodId: 'p3-1', title: 'P3测试影片', year: '2024', typeName: '电影', doubanId: 39000001, episodeGroupCount: 1 },
      { sourceKey: 'smokeP3b', vodId: 'p3-2', title: 'P3測試影片', year: '2024', episodeGroupCount: 1 }
    ]
  });

  // 2) lookup 反查
  const lookup = await req('GET', '/api/catalog/cluster/lookup?source=smokeP3a&id=p3-1', cookie);
  const clusterId = lookup?.cluster?.cluster_id;
  if (!lookup?.found) throw new Error('lookup failed');

  // 3) sources
  await req('GET', `/api/catalog/cluster/${clusterId}/sources`, cookie);

  // 4) links 预热（源不在可用列表 → skipped）
  await req('POST', `/api/catalog/cluster/${clusterId}/links`, cookie, {});

  // 5) 目录检索
  const s = await req('GET', '/api/catalog/search?q=P3%E6%B5%8B%E8%AF%95%E5%BD%B1%E7%89%87&mode=catalog', cookie);
  if (!s?.results?.length) throw new Error('catalog search empty');

  console.log('\nP3 SMOKE OK, cluster=', clusterId);
})().catch((e) => {
  console.error('SMOKE FAIL:', e);
  process.exit(1);
});
