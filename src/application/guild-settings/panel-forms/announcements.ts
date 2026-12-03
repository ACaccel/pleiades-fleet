/** `/announce` publisher roles. */
import { canEdit, roleLabel } from '../panel-context';
import { listOf, roleField } from '../panel-fields';
import { ids, list, type SettingsForm } from './common';

export const announcementForms = (): SettingsForm[] => [
  {
    id: 'announcements-roles',
    group: 'group.publisher_roles',
    authority: 'announcements.publisherRoleIds',
    available: (ctx) =>
      ctx.capabilities.features.announcements && canEdit(ctx, 'announcements.publisherRoleIds'),
    summary: (settings, ctx) =>
      settings.announcements.publisherRoleIds.length
        ? ctx.t('summary.publishers', {
            roles: list(
              settings.announcements.publisherRoleIds.map((id) => roleLabel(ctx, id)),
              ctx,
            ),
          })
        : ctx.t('summary.publishers_managers'),
    read: (settings) => ({ publisher_roles: [...settings.announcements.publisherRoleIds] }),
    fields: (values, ctx) => [
      roleField(
        'publisher_roles',
        ctx.t('parameter.publisherRoleIds'),
        ids(values, 'publisher_roles'),
        ctx,
        25,
        ctx.t('publisher_roles_hint'),
      ),
    ],
    apply: (draft, values) => {
      draft.announcements.publisherRoleIds = listOf(values, 'publisher_roles');
    },
    roles: [{ field: 'publisher_roles', editor: false }],
  },
];
