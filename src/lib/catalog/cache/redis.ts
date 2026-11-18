/* eslint-disable no-console */

/**
 * Catalog KV 缓存的 Redis / Kvrocks 实现（node-redis v4）。
 * 与 redis-base.db.ts 一致的 global symbol 连接复用策略；
 * 若 CATALOG_CACHE_URL 与主存储 KVROCKS_URL/REDIS_URL 相同，直接复用同一客户端。
 */

import { createClient, RedisClientType } from 'redis';

import type { CatalogConfig } from '../config';
import type { CachedPlayLinks } from '../types';

export interface ICatalogCacheBackend {
  readonly backend: string;
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<boolean>;
  del(key: string): Promise<void>;
  scan(prefix: string, limit?: number): Promise<string[]>;
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  release(key: string, value: string): Promise<void>;
  ping(): Promise<boolean>;

  getPlayLinks(
    clusterId: string,
    sourceKey: string,
    vodId: string
  ): Promise<CachedPlayLinks | null>;
  setPlayLinks(entry: Omit<CachedPlayLinks, 'cachedAt' | 'bytes'>): Promise<boolean>;
}

function createCatalogClient(url: string, globalSymbol: symbol): RedisClientType {
  let client: RedisClientType | undefined = (global as any)[globalSymbol];
  if (client) {
    if (!client.isOpen) client.connect().catch(() => undefined);
    return client;
  }

  client = createClient({
    url,
    socket: {
      reconnectStrategy: (retries: number) =>
        retries > 10 ? false : Math.min(1000 * Math.pow(2, retries), 30000),
      connectTimeout: 10000
    },
    pingInterval: 30000
  });
  client.on('error', (err) => {
    console.error('[catalog-cache] redis error:', err.message);
  });
  client.connect().catch((err) => {
    console.error('[catalog-cache] connect failed:', err?.message ?? err);
  });
  (global as any)[globalSymbol] = client;
  return client;
}

export class RedisCatalogCache implements ICatalogCacheBackend {
  readonly backend: string;

  private client: RedisClientType;
  private ttl: number;
  private maxBytes: number;

  constructor(cfg: CatalogConfig) {
    this.backend = cfg.cacheType; // 'redis' | 'kvrocks'
    this.ttl = cfg.ttlSeconds;
    this.maxBytes = cfg.maxValueBytes;
    // 与主存储同实例时复用同一连接（§3.5 允许）
    const sameAsMain =
      cfg.cacheUrl === (process.env.KVROCKS_URL || '') ||
      cfg.cacheUrl === (process.env.REDIS_URL || '');
    const symbolKey = sameAsMain
      ? '__MOONTV_KVROCKS_CLIENT__'
      : `__CATALOG_CACHE_CLIENT__:${cfg.cacheUrl}`;
    this.client = createCatalogClient(cfg.cacheUrl, Symbol.for(symbolKey));
  }

  private async withRetry<T>(op: () => Promise<T>, fallback: T): Promise<T> {
    for (let i = 0; i < 2; i++) {
      try {
        return await op();
      } catch (err: any) {
        if (i === 1) {
          console.error('[catalog-cache] op failed:', err?.message ?? err);
          return fallback;
        }
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
    return fallback;
  }

  async get<T>(key: string): Promise<T | null> {
    return this.withRetry(async () => {
      const v = await this.client.get(key);
      if (!v) return null;
      try {
        return JSON.parse(v) as T;
      } catch {
        return null;
      }
    }, null);
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<boolean> {
    const payload = JSON.stringify(value);
    if (Buffer.byteLength(payload, 'utf8') > this.maxBytes) return false;
    const ttl = ttlSeconds ?? this.ttl;
    return this.withRetry(async () => {
      await this.client.set(key, payload, { EX: ttl });
      return true;
    }, false);
  }

  async del(key: string): Promise<void> {
    await this.withRetry(async () => {
      await this.client.del(key);
      return undefined;
    }, undefined);
  }

  async scan(prefix: string, limit = 500): Promise<string[]> {
    return this.withRetry(async () => {
      const out: string[] = [];
      let cursor = 0;
      do {
        const res = await this.client.scan(cursor, { MATCH: `${prefix}*`, COUNT: 100 });
        cursor = Number(res.cursor);
        out.push(...res.keys);
      } while (cursor !== 0 && out.length < limit);
      return out;
    }, []);
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return this.withRetry(async () => {
      const ok = await this.client.set(key, value, { NX: true, EX: ttlSeconds });
      return ok === 'OK';
    }, false);
  }

  async release(key: string, value: string): Promise<void> {
    await this.withRetry(async () => {
      // kvrocks 不支持 Lua EVAL，用 GET+DEL 近似（锁竞争窗口极小）
      const cur = await this.client.get(key);
      if (cur === value) await this.client.del(key);
      return undefined;
    }, undefined);
  }

  async ping(): Promise<boolean> {
    return this.withRetry(async () => {
      await this.client.ping();
      return true;
    }, false);
  }

  async getPlayLinks(
    clusterId: string,
    sourceKey: string,
    vodId: string
  ): Promise<CachedPlayLinks | null> {
    const key = `cat:play:${clusterId}:${sourceKey}:${vodId}`;
    const raw = await this.client
      .get(key)
      .catch(() => null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as CachedPlayLinks;
      if (!Array.isArray(parsed.links) || parsed.links.length === 0) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async setPlayLinks(
    entry: Omit<CachedPlayLinks, 'cachedAt' | 'bytes'>
  ): Promise<boolean> {
    const ttl = entry.ttlSeconds > 0 ? entry.ttlSeconds : this.ttl;
    const payload: CachedPlayLinks = {
      clusterId: entry.clusterId,
      sourceKey: entry.sourceKey,
      vodId: entry.vodId,
      episodeTitles: entry.episodeTitles,
      links: entry.links.slice(0, 400),
      detail: entry.detail,
      cachedAt: Date.now(),
      ttlSeconds: ttl,
      bytes: 0
    };
    const key = `cat:play:${payload.clusterId}:${payload.sourceKey}:${payload.vodId}`;
    payload.bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body, 'utf8') > this.maxBytes) return false;
    return this.withRetry(async () => {
      await this.client.set(key, body, { EX: ttl });
      return true;
    }, false);
  }
}
