/**
 * 图片防盗链 Referer 解析。
 *
 * 背景：图片代理原先把 `Referer` 设成图片自身的站点（如 `https://img3.doubanio.com/`），
 * 这类“站点等于 CDN”的 Referer 会被部分图床判定为非法来源并限速。
 * 实测豆瓣图床：Referer 为 CDN 域名时 500KB 图片要 9.0s（约 55KB/s），
 * 换成豆瓣页面域名后只需 0.07s（约 7MB/s），两者都能拿到图片。
 *
 * 因此优先返回“引用该图片的页面”域名，未知站点才退回图片自身站点以保留防盗链效果。
 */

/** 图床域名 → 允许防盗链的页面 origin（精确域名或 `.` 开头的后缀匹配） */
const PAGE_ORIGIN_BY_HOST: Record<string, string> = {
  // 豆瓣图床：img1..img9.doubanio.com、*.douban.com
  '.doubanio.com': 'https://movie.douban.com',
  '.douban.com': 'https://movie.douban.com',
  // B 站图床：i0.hdslb.com 等
  '.hdslb.com': 'https://www.bilibili.com',
  '.bilibili.com': 'https://www.bilibili.com',
};

function matchPageOrigin(hostname: string): string | null {
  for (const [pattern, origin] of Object.entries(PAGE_ORIGIN_BY_HOST)) {
    if (pattern.startsWith('.')) {
      if (hostname === pattern.slice(1) || hostname.endsWith(pattern))
        return origin;
    } else if (hostname === pattern) {
      return origin;
    }
  }
  return null;
}

/**
 * 返回用于上游请求的 Referer 与 Origin。
 * Origin 与 Referer 保持一致，避免浏览器式 CORS 头与页面域名不匹配。
 */
export function resolveHotlinkHeaders(imageUrl: string): {
  referer: string;
  origin: string;
} {
  let url: URL;
  try {
    url = new URL(imageUrl);
  } catch {
    return { referer: '', origin: '' };
  }

  const pageOrigin = matchPageOrigin(url.hostname.toLowerCase());
  if (pageOrigin) {
    return { referer: `${pageOrigin}/`, origin: pageOrigin };
  }

  // 未知图床：沿用图片自身站点，保持原有防盗链行为
  const selfOrigin = `${url.protocol}//${url.host}`;
  return { referer: `${selfOrigin}/`, origin: selfOrigin };
}
