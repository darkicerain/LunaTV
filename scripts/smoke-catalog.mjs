// 一次性冒烟脚本：登录 → 调用 /api/catalog/* → 打印结果
const BASE = process.env.BASE || 'http://localhost:3000';
const USER = process.env.SMOKE_USER || 'admin';
const PASS = process.env.SMOKE_PASS || 'b3oUEVkiyXvQ8xOjL5gd';

async function main() {
  const login = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS })
  });
  const setCookie = login.headers.get('set-cookie');
  console.log('login', login.status, setCookie ? 'cookie ok' : 'no cookie');
  if (!setCookie) throw new Error('login failed');
  const cookie = setCookie.split(';')[0];

  const call = async (path, init) => {
    const r = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { cookie, 'content-type': 'application/json', ...(init?.headers || {}) }
    });
    const text = await r.text();
    console.log(`\n== ${init?.method || 'GET'} ${path} -> ${r.status}`);
    console.log(text.slice(0, 1200));
    return { status: r.status, text };
  };

  await call('/api/catalog/stats');
  await call('/api/catalog/ingest', {
    method: 'POST',
    body: JSON.stringify({
      items: [
        { sourceKey: 'demoA', vodId: '1', title: '冒烟测试作品 第一季', year: '2020', typeName: '国产动漫', doubanId: 35211111, episodeGroupCount: 12 },
        { sourceKey: 'demoB', vodId: '77', title: '冒烟测试作品 第1季', year: '2021', episodeGroupCount: 12 }
      ]
    })
  });
  await call('/api/catalog/ingest', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'resolve',
      item: { sourceKey: 'demoC', vodId: '9', title: '冒烟测试作品', year: '2020', doubanId: 35211111 }
    })
  });
  await call('/api/catalog/migrate-records', { method: 'POST' });
  await call('/api/catalog/stats');
}

main().catch((e) => {
  console.error('smoke failed:', e);
  process.exit(1);
});
