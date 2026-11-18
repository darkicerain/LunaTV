'use client';

import {
  ChevronDown,
  Database,
  Home,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';

import { ADMIN_SECTION_GROUPS } from '@/lib/admin-sections';

import { ThemeToggle } from '@/components/ThemeToggle';

/** 一级导航项（分组之外的独立页面）。后续新增 /admin/* 顶层页面时在此登记。 */
const ADMIN_NAV: { href: string; label: string; icon: typeof Settings }[] = [
  { href: '/admin', label: '后台总览', icon: Settings },
  { href: '/admin/catalog', label: '视频目录', icon: Database },
];

export default function AdminShell({
  children,
  role,
  username,
}: {
  children: React.ReactNode;
  role: 'owner' | 'admin';
  username?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const inSettings = pathname.startsWith('/admin/settings');
  // 进入分区页时默认展开配置分组（初始值即可，无需 effect）
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    settings: inSettings,
  }));
  const toggleGroup = (key: string) =>
    setOpenGroups((p) => ({ ...p, [key]: !p[key] }));

  const handleLogout = async () => {
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch {
      // 注销请求失败仍跳转登录页
    }
    router.push('/login');
  };

  return (
    <div className='min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100'>
      {/* 顶栏：与前台导航完全独立 */}
      <header className='sticky top-0 z-40 flex h-12 items-center gap-2 border-b border-gray-200 bg-white/95 px-3 backdrop-blur dark:border-gray-800 dark:bg-gray-900/95'>
        <button
          type='button'
          onClick={() => setCollapsed((v) => !v)}
          className='rounded-md p-1.5 text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800'
          aria-label={collapsed ? '展开侧边栏' : '折叠侧边栏'}
        >
          {collapsed ? <PanelLeftOpen className='h-4 w-4' /> : <PanelLeftClose className='h-4 w-4' />}
        </button>
        <Link href='/admin' className='text-sm font-semibold'>
          管理后台
        </Link>
        <div className='ml-auto flex items-center gap-1.5 text-sm'>
          <span className='hidden px-2 text-xs text-gray-500 sm:inline dark:text-gray-400'>
            {username ? `${username} · ${role === 'owner' ? '站长' : '管理员'}` : ''}
          </span>
          <ThemeToggle />
          <Link
            href='/'
            className='flex items-center gap-1 rounded-md px-2 py-1.5 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
          >
            <Home className='h-4 w-4' />
            <span className='hidden sm:inline'>前台首页</span>
          </Link>
          <button
            type='button'
            onClick={handleLogout}
            className='flex items-center gap-1 rounded-md px-2 py-1.5 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
          >
            <LogOut className='h-4 w-4' />
            <span className='hidden sm:inline'>退出登录</span>
          </button>
        </div>
      </header>

      <div className='flex min-h-[calc(100vh-3rem)]'>
        {/* 可折叠左侧二级导航 */}
        <nav
          className={`${
            collapsed ? 'w-12' : 'w-44'
          } shrink-0 border-r border-gray-200 bg-white py-3 transition-all dark:border-gray-800 dark:bg-gray-900`}
        >
          <ul className='space-y-1 px-1.5'>
            {ADMIN_NAV.map((item) => {
              const active =
                pathname === item.href ||
                (item.href !== '/admin' && pathname.startsWith(`${item.href}/`));
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    title={item.label}
                    className={`flex items-center gap-2 rounded-md px-2 py-2 text-sm ${
                      active
                        ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                        : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Icon className='h-4 w-4 shrink-0' />
                    {!collapsed && <span className='truncate'>{item.label}</span>}
                  </Link>
                </li>
              );
            })}

            {/* 配置管理：按分类展开二级菜单（/admin/settings/<section>） */}
            <li>
              <button
                type='button'
                onClick={() => toggleGroup('settings')}
                title='配置管理'
                className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm ${
                  inSettings
                    ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                    : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                }`}
              >
                <Settings className='h-4 w-4 shrink-0' />
                {!collapsed && (
                  <>
                    <span className='flex-1 truncate text-left'>配置管理</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 transition-transform ${openGroups.settings ? 'rotate-180' : ''}`}
                    />
                  </>
                )}
              </button>
              {!collapsed && openGroups.settings && (
                <ul className='mt-1 ml-3 space-y-1 border-l border-gray-200 pl-2 dark:border-gray-800'>
                  {ADMIN_SECTION_GROUPS.map((group) => {
                    const items = group.items.filter(
                      (s) => !s.ownerOnly || role === 'owner'
                    );
                    if (items.length === 0) return null;
                    const GroupIcon = group.icon;
                    const groupActive = items.some(
                      (s) => pathname === `/admin/settings/${s.key}`
                    );
                    return (
                      <li key={group.key}>
                        <Link
                          href={`/admin/settings/${group.items[0].key}`}
                          title={group.label}
                          className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium ${
                            groupActive
                              ? 'text-gray-900 dark:text-gray-100'
                              : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'
                          }`}
                        >
                          <GroupIcon className='h-3.5 w-3.5 shrink-0' />
                          <span className='truncate'>{group.label}</span>
                        </Link>
                        <ul className='mt-0.5 ml-2 space-y-0.5'>
                          {group.items.map((s) => {
                            const href = `/admin/settings/${s.key}`;
                            const active = pathname === href;
                            return (
                              <li key={s.key}>
                                <Link
                                  href={href}
                                  title={s.label}
                                  className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs ${
                                    active
                                      ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                                      : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'
                                  }`}
                                >
                                  <span className='truncate'>{s.label}</span>
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          </ul>
        </nav>

        {/* 主内容：后台表格密集，桌面优先，不受前台 max-w/padding 约束 */}
        <main
          className='min-w-0 flex-1 px-3 py-4 sm:px-6 sm:py-6'
          translate='no'
        >
          {children}
        </main>
      </div>
    </div>
  );
}
