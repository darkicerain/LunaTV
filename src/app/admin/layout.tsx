import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { getAdminRoleFromAuthInfo } from '@/lib/admin-auth';
import { getAuthInfoFromNextCookies } from '@/lib/auth';
import { getSiteName } from '@/lib/site-runtime-config';

import AdminShell from '@/components/admin/AdminShell';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const siteName = await getSiteName();
  return {
    title: `管理后台 · ${siteName}`,
    description: '站点与用户管理',
  };
}

/**
 * 后台独立布局：不复用前台 layout，不挂载导航栏 / 下载面板 / 聊天浮窗 / 观影房等前台组件。
 * 鉴权在此前置，比各 API 各自 ensureAdmin 更早失败、更省渲染。
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const authInfo = getAuthInfoFromNextCookies(cookieStore);
  const role = await getAdminRoleFromAuthInfo(authInfo);

  if (!role) {
    redirect('/login?redirect=/admin');
  }

  return (
    <AdminShell role={role} username={authInfo?.username}>
      {children}
    </AdminShell>
  );
}
