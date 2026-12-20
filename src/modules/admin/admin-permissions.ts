/**
 * Права персоналу адмінки. Єдине джерело правди для бекенду; ролі (набори прав)
 * зберігаються в колекції `admin_roles` і редагуються у вкладці «Ролі».
 */
export const ADMIN_PERMISSIONS = [
  'moderation.requests',
  'moderation.proposals',
  'moderation.reports',
  'users.block',
  'content.blog',
  'content.pricing',
  'content.pages',
  'analytics.view',
  'analytics.traffic',
  'logs.view',
  'staff.manage',
  'roles.manage',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** Ключ ролі (slug). Ролі, крім системної `admin`, створюються в адмінці. */
export type AdminRole = string;
export const ROLE_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

/** Системна роль: завжди має всі права, її не можна змінити чи видалити. */
export const SYSTEM_ADMIN_ROLE = 'admin';

/** Ролі, які створюються при першому запуску (далі їх можна змінювати). */
export const DEFAULT_ROLES: {
  key: string;
  name: string;
  permissions: readonly AdminPermission[];
}[] = [
  { key: SYSTEM_ADMIN_ROLE, name: 'Адміністратор', permissions: ADMIN_PERMISSIONS },
  {
    key: 'moderator',
    name: 'Модератор',
    permissions: [
      'moderation.requests',
      'moderation.proposals',
      'moderation.reports',
      'users.block',
    ],
  },
  {
    key: 'editor',
    name: 'Редактор',
    permissions: ['content.blog', 'content.pricing', 'content.pages'],
  },
  { key: 'analyst', name: 'Аналітик', permissions: ['analytics.view', 'analytics.traffic'] },
];

export function isAdminPermission(value: string): value is AdminPermission {
  return (ADMIN_PERMISSIONS as readonly string[]).includes(value);
}
