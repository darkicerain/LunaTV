/* eslint-disable no-console */

/**
 * Catalog KV 缓存的 Upstash REST 实现（无磁盘/Serverless 部署，决策 1.1）。
 * 只用 fetch 实现目录需要的命令子集（GET/SET EX/DEL/SCAN/SET NX/PING），无额外依赖。
 */

import { type ICatalogCacheBackend, MAX_VALUE_BYTES } from './redis';
import type { CatalogConfig } from '../config';
import type { CachedPlayLinks } from '../types';

interface UpstashResp {
  result?: unknown;
  error?: string;
}

export class UpstashCatalogCache implements ICatalogCacheBackend {
  readonly backend = 'upstash';

  private url: string;
  private token: string;
  private ttl: number;

  constructor(cfg: CatalogConfig) {
    this.url = cfg.cacheUrl.replace(/\/+$/, '');
    this.token = cfg.upstashToken || '';
    this.ttl = cfg.ttlSeconds;
  }

  private async cmd<T>(...args: unknown[]): Promise<T | undefined> {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(this.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(args)
        });
        const j = (await res.json()) as UpstashResp;
        if (j.error) throw new Error(j.error);
        return j.result as T;
      } catch (err) {
        if (i === 1) {
          console.error('[catalog-cache] upstash op failed:', (err as Error)?.message ?? err);
          return undefined;
        }
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
    return undefined;
  }

  async get<T>(key: string): Promise<T | null> {
    const v = await this.cmd<string | null>('GET', key);
    if (!v) return null;
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<boolean> {
    const payload = JSON.stringify(value);
    if (Buffer.byteLength(payload, 'utf8') > MAX_VALUE_BYTES) return false;
    const ttl = ttlSeconds ?? this.ttl;
    const r = await this.cmd<string>('SET', key, payload, 'EX', ttl);
    return r === 'OK';
  }

  async del(key: string): Promise<void> {
    await this.cmd('DEL', key);
  }

  async scan(prefix: string, limit = 500): Promise<string[]> {
    const out: string[] = [];
    let cursor = '0';
    for (let i = 0; i < 100 && out.length < limit; i++) {
      const r = await this.cmd<[string, string[]]>(
        'SCAN',
        cursor,
        'MATCH',
        `${prefix}*`,
        'COUNT',
        '200'
      );
      if (!r) break;
      cursor = r[0];
      out.push(...r[1]);
      if (cursor === '0') break;
    }
    return out.slice(0, limit);
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const r = await this.cmd<string>('SET', key, value, 'EX', ttlSeconds, 'NX');
    return r === 'OK';
  }

  async release(key: string, _value: string): Promise<void> {
    // Upstash 支持 EVAL 但为与 kvrocks 行为一致，同样用简单 DEL
    await this.cmd('DEL', key);
  }

  async ping(): Promise<boolean> {
    const r = await this.cmd<string>('PING');
    return r === 'PONG';
  }

  async getPlayLinks(
    clusterId: string,
    sourceKey: string,
    vodId: string
  ): Promise<CachedPlayLinks | null> {
    const parsed = await this.get<CachedPlayLinks>(
      `cat:play:${clusterId}:${sourceKey}:${vodId}`
    );
    if (!parsed || !Array.isArray(parsed.links) || parsed.links.length === 0) return null;
    return parsed;
  }

  async setPlayLinks(
    entry: Omit<CachedPlayLinks, 'cachedAt' | 'bytes'>
  ): Promise<boolean> {
    // 决策 1.6：直链缓存不做大小/集数限制
    const ttl = entry.ttlSeconds > 0 ? entry.ttlSeconds : this.ttl;
    const payload: CachedPlayLinks = {
      clusterId: entry.clusterId,
      sourceKey: entry.sourceKey,
      vodId: entry.vodId,
      episodeTitles: entry.episodeTitles,
      links: entry.links,
      detail: entry.detail,
      cachedAt: Date.now(),
      ttlSeconds: ttl,
      bytes: 0
    };
    payload.bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    const r = await this.cmd<string>(
      'SET',
      `cat:play:${payload.clusterId}:${payload.sourceKey}:${payload.vodId}`,
      JSON.stringify(payload),
      'EX',
      ttl
    );
    return r === 'OK';
  }
}
