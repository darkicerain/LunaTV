'use client';

import { Database, Home, LogOut, PanelLeftClose, PanelLeftOpen, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';

import { ThemeToggle } from '@/components/ThemeToggle';

/** 后台导航项。后续新增 /admin/* 子页面时在此登记即可。 */
const ADMIN_NAV: { href: string; label: string; icon: typeof Settings }[] = [
  { href: '/admin', label: '后台设置', icon: Settings },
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
