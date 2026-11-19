/* eslint-disable no-console, @typescript-eslint/no-explicit-any */
/**
 * 混合存储路由（用户决策 2026-11：元数据存关系数据库，只有缓存数据存 KV 数据库）
 *
 * 通过 Proxy 把 IStorage 调用按方法名路由：
 * - getCache/setCache/deleteCache/clearExpiredCache → KV 缓存后端（未配置时回落元数据库的 cache 表）
 * - client / withRetry → KV 缓存后端的原始客户端（calendar、邀请码等直连通路）；无 KV 时回落元数据后端
 * - 其余全部方法（用户/播放记录/收藏/提醒/配置/统计/崩溃日志…）→ 元数据后端
 *
 * DbManager 用 `typeof (this.storage as any).xxx === 'function'` 探测可选方法，
 * Proxy 会把任意未显式定义的方法转发到元数据后端，保持 duck-typing 兼容。
 */

import type { IStorage } from './types';

const CACHE_METHODS = new Set([
  'getCache',
  'setCache',
  'deleteCache',
  'clearExpiredCache'
]);

export function createHybridStorage(
  metadata: IStorage,
  cache: IStorage | null
): IStorage {
  const cacheTarget = cache ?? metadata;

  const target = { __storageKind: 'hybrid' };
  return new Proxy(target as any, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;

      if (prop === '__storageKind') return 'hybrid';

      if (prop === 'client') {
        return (cacheTarget as any)?.client;
      }
      if (prop === 'withRetry') {
        if (typeof (cacheTarget as any).withRetry === 'function') {
          return (cacheTarget as any).withRetry.bind(cacheTarget);
        }
        return (op: () => any) => op();
      }

      if (CACHE_METHODS.has(prop)) {
        const fn = (cacheTarget as any)[prop];
        return typeof fn === 'function' ? fn.bind(cacheTarget) : undefined;
      }

      const fn = (metadata as any)[prop];
      return typeof fn === 'function' ? fn.bind(metadata) : fn;
    }
  }) as unknown as IStorage;
}
