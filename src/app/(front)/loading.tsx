import PageContentSkeleton from '@/components/PageContentSkeleton';

/**
 * 前台路由的即时加载状态（instant loading state）。
 *
 * 前台页面都是动态路由，此前没有任何 loading 边界，客户端跳转时界面毫无变化，
 * 用户不知道点击是否生效；同时 Next 也只有在存在 loading.js 时才会预取动态路由。
 * 这里放一个轻量骨架，配合顶部导航进度条给出即时反馈。
 */
export default function Loading() {
  return <PageContentSkeleton />;
}
