/**
 * 后台配置分区注册表（后台拆分）。
 * 左侧二级菜单与各分区子页面（/admin/settings/[section]）共用此定义。
 * tabTitle 必须与 /admin/page.tsx 中对应 CollapsibleTab 的 title 完全一致，
 * 分区页据此只渲染对应的配置块。新增/改名配置块时同步维护此处。
 */

import {
  Activity,
  Brain,
  Database,
  Download,
  FileText,
  FolderOpen,
  KeyRound,
  Layout,
  MessageSquare,
  Settings,
  Shield,
  TestTube,
  Ticket,
  Tv,
  Upload,
  Users,
  Video,
} from 'lucide-react';

export interface AdminSection {
  key: string;
  label: string;
  tabTitle: string;
  icon?: typeof Settings;
  /** 仅站长（owner）可见 */
  ownerOnly?: boolean;
}

export interface AdminSectionGroup {
  key: string;
  label: string;
  icon: typeof Settings;
  items: AdminSection[];
}

export const ADMIN_SECTION_GROUPS: AdminSectionGroup[] = [
  {
    key: 'site',
    label: '站点与界面',
    icon: Layout,
    items: [
      { key: 'siteConfig', label: '站点配置', tabTitle: '站点配置', icon: Settings },
      { key: 'homePageConfig', label: '首页模块配置', tabTitle: '首页模块配置', icon: Layout },
      { key: 'categoryConfig', label: '分类配置', tabTitle: '分类配置', icon: FolderOpen },
    ],
  },
  {
    key: 'sources',
    label: '播放源',
    icon: Video,
    items: [
      { key: 'videoSource', label: '视频源配置', tabTitle: '视频源配置', icon: Video },
      { key: 'sourceTest', label: '源检测', tabTitle: '源检测', icon: TestTube },
      { key: 'liveSource', label: '直播源配置', tabTitle: '直播源配置', icon: Tv },
      { key: 'netdiskConfig', label: '网盘搜索配置', tabTitle: '网盘搜索配置', icon: Database },
      { key: 'embyConfig', label: 'Emby私人影库', tabTitle: 'Emby私人影库', icon: FolderOpen },
      { key: 'youtubeConfig', label: 'YouTube配置', tabTitle: 'YouTube配置', icon: Video },
      { key: 'bilibiliConfig', label: 'Bilibili配置', tabTitle: 'Bilibili配置', icon: Video },
      { key: 'customAdFilter', label: '自定义去广告', tabTitle: '自定义去广告', icon: Video },
    ],
  },
  {
    key: 'users',
    label: '用户与登录',
    icon: Users,
    items: [
      { key: 'userConfig', label: '用户配置', tabTitle: '用户配置', icon: Users },
      { key: 'inviteCodeManager', label: '邀请码管理', tabTitle: '邀请码管理', icon: Ticket, ownerOnly: true },
      { key: 'telegramAuthConfig', label: 'Telegram 登录', tabTitle: 'Telegram 登录配置', ownerOnly: true },
      { key: 'oidcAuthConfig', label: 'OIDC 登录', tabTitle: 'OIDC 登录配置', icon: KeyRound, ownerOnly: true },
      { key: 'tvboxSecurityConfig', label: 'TVBox安全配置', tabTitle: 'TVBox安全配置', icon: Settings },
      { key: 'trustedNetworkConfig', label: '信任网络配置', tabTitle: '信任网络配置', icon: Shield, ownerOnly: true },
    ],
  },
  {
    key: 'features',
    label: '功能扩展',
    icon: Brain,
    items: [
      { key: 'aiRecommendConfig', label: 'AI推荐配置', tabTitle: 'AI推荐配置', icon: Brain },
      { key: 'watchRoomConfig', label: '观影室配置', tabTitle: '观影室配置', icon: Users },
      { key: 'danmuApiConfig', label: '弹幕API配置', tabTitle: '弹幕API配置', icon: MessageSquare, ownerOnly: true },
      { key: 'downloadConfig', label: '下载配置', tabTitle: '下载配置', icon: Download },
    ],
  },
  {
    key: 'system',
    label: '系统运维',
    icon: Database,
    items: [
      { key: 'configFile', label: '配置文件', tabTitle: '配置文件', icon: FileText, ownerOnly: true },
      { key: 'cacheManager', label: '缓存管理', tabTitle: '缓存管理', icon: Database, ownerOnly: true },
      { key: 'dataMigration', label: '数据迁移', tabTitle: '数据迁移', icon: Upload, ownerOnly: true },
      { key: 'performanceMonitor', label: '性能监控', tabTitle: '性能监控', icon: Activity, ownerOnly: true },
    ],
  },
];

export function findAdminSection(key: string): AdminSection | undefined {
  for (const g of ADMIN_SECTION_GROUPS) {
    const it = g.items.find((s) => s.key === key);
    if (it) return it;
  }
  return undefined;
}

export const ADMIN_SECTION_KEYS: string[] = ADMIN_SECTION_GROUPS.flatMap((g) =>
  g.items.map((s) => s.key)
);
