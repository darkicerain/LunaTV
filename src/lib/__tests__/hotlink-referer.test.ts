/**
 * 图片代理防盗链 Referer 解析。
 *
 * 关键点：豆瓣图床把「Referer 站点 == CDN 站点」的请求判定为非法来源并限速到约 55KB/s，
 * 换成豆瓣页面域名后速度提升两个数量级，且图片仍能正常返回。
 */

import { resolveHotlinkHeaders } from '../hotlink-referer';

describe('resolveHotlinkHeaders', () => {
  it('豆瓣图床改用豆瓣页面域名', () => {
    expect(
      resolveHotlinkHeaders(
        'https://img3.doubanio.com/view/photo/l/public/p1.jpg',
      ),
    ).toEqual({
      referer: 'https://movie.douban.com/',
      origin: 'https://movie.douban.com',
    });
  });

  it('douban.com 主站图床同样映射', () => {
    expect(
      resolveHotlinkHeaders('https://img1.doubanio.com/a.webp').referer,
    ).toBe('https://movie.douban.com/');
    expect(
      resolveHotlinkHeaders('https://movie.douban.com/img/x.jpg').referer,
    ).toBe('https://movie.douban.com/');
  });

  it('B 站图床改用 bilibili.com', () => {
    expect(
      resolveHotlinkHeaders('https://i0.hdslb.com/bfs/face/x.jpg').referer,
    ).toBe('https://www.bilibili.com/');
  });

  it('未知图床沿用图片自身站点', () => {
    expect(resolveHotlinkHeaders('https://cdn.example.com/a.jpg')).toEqual({
      referer: 'https://cdn.example.com/',
      origin: 'https://cdn.example.com',
    });
  });

  it('非法 URL 返回空字符串', () => {
    expect(resolveHotlinkHeaders('not a url')).toEqual({
      referer: '',
      origin: '',
    });
  });
});
