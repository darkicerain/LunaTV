'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';

/**
 * 全局导航进度条：点击导航后立即给出「已响应」的反馈。
 *
 * 背景：前台页面都是动态路由，冷启动渲染可能要几百毫秒到几秒；此前 FastLink
 * 关闭了 prefetch，客户端也没有 loading 边界，所以点击后界面毫无变化，
 * 用户不知道点击是否生效。
 *
 * 实现：一个模块级 pending 计数器 + 顶层细进度条。
 * - `beginNavigation()` 由链接点击同步调用，保证零延迟反馈；
 * - 同时给 `window.fetch` 打一层补丁，凡是不带 RSC 头的页面级请求
 *   （含 <Link>/router.push 自己发起的 RSC 请求）也计入 pending，
 *   这样非 FastLink 的普通 Link 也有反馈；
 * - 路由（pathname/search）变化或计数归零即结束，并有超时兜底，
 *   避免请求异常时进度条卡住。
 *
 * 反馈做了 150ms 去抖（CSS animation-delay + 初始 opacity:0）：
 * 跳转很快时不会闪一下，只有真正慢的请求才会显示。
 */

const SHOW_DELAY_MS = 150;
const MAX_PENDING_MS = 15000;

type Listener = () => void;

let pending = 0;
let safetyTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((l) => l());
}

function scheduleSafety() {
  if (safetyTimer) clearTimeout(safetyTimer);
  safetyTimer = setTimeout(() => {
    pending = 0;
    emit();
  }, MAX_PENDING_MS);
}

function clearSafety() {
  if (safetyTimer) {
    clearTimeout(safetyTimer);
    safetyTimer = null;
  }
}

function finishAll() {
  if (pending > 0) {
    pending = 0;
    clearSafety();
    emit();
  }
}

/** 供链接点击等同步事件调用，让进度条立刻出现 */
export function beginNavigation() {
  pending += 1;
  if (pending === 1) scheduleSafety();
  emit();
}

function endNavigation() {
  if (pending > 0) pending -= 1;
  if (pending === 0) clearSafety();
  else scheduleSafety();
  emit();
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return pending > 0;
}

let fetchPatched = false;
/** 给页面级请求计数：覆盖所有走 fetch 的客户端导航（含原生 Link） */
function instrumentFetch() {
  if (
    fetchPatched ||
    typeof window === 'undefined' ||
    typeof window.fetch !== 'function'
  ) {
    return;
  }
  fetchPatched = true;
  const original = window.fetch.bind(window);

  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    let counts = false;
    try {
      const url =
        typeof input === 'string'
          ? new URL(input, window.location.href)
          : input instanceof URL
            ? new URL(input.href, window.location.href)
            : new URL(input.url, window.location.href);
      const sameOrigin = url.origin === window.location.origin;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      // 只关心页面 / RSC 请求；/api/* 属于页面内部数据加载，不阻塞跳转
      const isApi = url.pathname.startsWith('/api/');
      const isAsset = url.pathname.startsWith('/_next/');
      const rsc =
        url.searchParams.has('_rsc') ||
        (init?.headers && new Headers(init.headers).has('RSC')) ||
        (input instanceof Request && input.headers.has('RSC'));
      counts =
        sameOrigin &&
        method === 'GET' &&
        !isApi &&
        !isAsset &&
        (rsc || url.pathname === window.location.pathname);
    } catch {
      counts = false;
    }

    if (!counts) return original(input, init);

    beginNavigation();
    return original(input, init).finally(endNavigation);
  };
}

/**
 * 监听所有站内链接的点击（capture 阶段，先于路由处理），
 * 保证「点击的那一刻」进度条就出现，不依赖 fetch 是否发起。
 */
let clickWatched = false;
function watchInternalLinks() {
  if (clickWatched || typeof document === 'undefined') return;
  clickWatched = true;

  document.addEventListener(
    'click',
    (event) => {
      const e = event as MouseEvent;
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      )
        return;

      const anchor = (e.target as Element | null)?.closest?.(
        'a[href]',
      ) as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;

      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#')) return;

      try {
        const url = new URL(href, window.location.href);
        if (url.origin !== window.location.origin) return;
        if (
          url.pathname === window.location.pathname &&
          url.search === window.location.search
        )
          return;
      } catch {
        return;
      }

      beginNavigation();
    },
    true,
  );
}

export default function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const pendingNav = useSyncExternalStore(subscribe, getSnapshot, () => false);

  useEffect(() => {
    instrumentFetch();
    watchInternalLinks();
  }, []);

  // 目标路由一旦切换（或查询串变化），说明这次导航已经完成
  useEffect(() => {
    finishAll();
  }, [pathname, searchParams]);

  return (
    <div
      aria-hidden
      className='nav-progress-bar'
      data-pending={pendingNav ? '' : undefined}
      style={{ transitionDelay: pendingNav ? `${SHOW_DELAY_MS}ms` : '0ms' }}
    >
      <div className='nav-progress-track' />
    </div>
  );
}
