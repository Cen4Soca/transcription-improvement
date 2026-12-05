import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { UserRole } from '../types/user';

interface NavItem {
  to: string;
  /** Translation key in the `navigation` namespace. */
  labelKey: string;
  /** If set, only these roles can see the link */
  allowedRoles?: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', labelKey: 'sessionList' },
  { to: '/assigned', labelKey: 'myTasks' },
  { to: '/joinable', labelKey: 'joinableSessions' },
  { to: '/upload', labelKey: 'mediaUpload' },
  { to: '/language-models', labelKey: 'languageModels', allowedRoles: ['ADMIN', 'TEAM_LEADER'] },
  { to: '/glossary', labelKey: 'glossary' },
  { to: '/ranking', labelKey: 'ranking' },
  { to: '/admin', labelKey: 'admin', allowedRoles: ['ADMIN'] },
];

export interface NavigationProps {
  userRole?: UserRole;
  /** Display name of the currently authenticated user */
  displayName?: string;
  /** Called when the user clicks the logout button */
  onLogout?: () => void;
}

/**
 * Navigation - アプリケーション共通ナビゲーションメニュー
 *
 * - 全ユーザー向けリンク: セッション一覧、メディアアップロード、ランキング
 * - Admin/TeamLeader 向け: 言語モデル管理
 * - 全ユーザー向け: 用語集（編集は TeamLeader 以上）
 * - Admin 向け: 管理
 * - 右端にユーザー表示名とログアウトボタンを表示
 *
 * Requirements: 2.1, 6.1, 7.1
 */
export function Navigation({ userRole, displayName, onLogout }: NavigationProps) {
  const { t } = useTranslation('common');
  const { t: tNav } = useTranslation('navigation');
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (!item.allowedRoles) return true;
    if (!userRole) return false;
    return item.allowedRoles.includes(userRole);
  });

  return (
    <nav className="bg-white border-b border-gray-200" aria-label={tNav('ariaLabel')}>
      <div className="max-w-7xl mx-auto px-4">
        <div className="flex items-center h-14 gap-1">
          <span className="shrink-0 whitespace-nowrap text-sm font-semibold text-gray-900 mr-4 xl:mr-6">
            Transcription Review
          </span>
          {/*
            メニュー項目は折り返さない（日本語は文字単位で折り返されるため）。
            余白は画面幅に応じて詰め、それでも収まらない場合（文言の長い言語など）は
            メニュー部分のみ横スクロールにして 2 行表示を避ける。
            py-1 はスクロール領域でフォーカスリングが切れないための余白。
          */}
          <ul
            className="flex min-w-0 items-center gap-0.5 py-1 overflow-x-auto xl:gap-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="menubar"
          >
            {visibleItems.map((item) => (
              <li key={item.to} role="none" className="shrink-0">
                <NavLink
                  to={item.to}
                  end={item.to === '/'}
                  role="menuitem"
                  className={({ isActive }) =>
                    `block whitespace-nowrap px-2 py-2 text-sm rounded-md transition-colors xl:px-3 ${
                      isActive
                        ? 'bg-blue-50 text-blue-700 font-medium'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                    }`
                  }
                >
                  {tNav(item.labelKey)}
                </NavLink>
              </li>
            ))}
          </ul>
          {onLogout && (
            <div className="ml-auto flex shrink-0 items-center gap-2 pl-2 xl:gap-3">
              {displayName && (
                <NavLink
                  to="/profile"
                  title={displayName}
                  className={({ isActive }) =>
                    `inline-block max-w-40 truncate text-sm rounded-md px-2 py-1 transition-colors ${
                      isActive
                        ? 'bg-blue-50 text-blue-700 font-medium'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                    }`
                  }
                  data-testid="nav-display-name"
                >
                  {displayName}
                </NavLink>
              )}
              <button
                type="button"
                onClick={onLogout}
                className="whitespace-nowrap px-2 py-2 text-sm rounded-md text-gray-600 hover:text-gray-900 hover:bg-gray-100 transition-colors xl:px-3"
              >
                {t('logout')}
              </button>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}
