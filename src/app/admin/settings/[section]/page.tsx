import { notFound } from 'next/navigation';

import { findAdminSection } from '@/lib/admin-sections';

import { AdminSectionPage } from '@/app/admin/page';

/**
 * 后台配置分区页：每个配置块独立成页（/admin/settings/<section>），
 * 由左侧二级菜单进入。渲染复用 page.tsx 中的配置组件，按 section 过滤。
 * 鉴权由 /admin/layout.tsx 统一前置；owner-only 分区在菜单中隐藏，直接访问时按 key 渲染。
 */
export default async function AdminSettingsSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!findAdminSection(section)) notFound();
  return <AdminSectionPage section={section} />;
}
