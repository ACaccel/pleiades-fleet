import { canEdit, roleLabel, userLabel } from '../panel-context';
import { listOf, roleField, userField } from '../panel-fields';
import { ids, list, type SettingsForm } from './common';

/** Thread claim reviewers; any listed member or holder of a listed role reviews. */
export const threadManagementForms = (): SettingsForm[] => [
  {
    id: 'thread_management-reviewers',
    group: 'group.claim_reviewers',
    authority: 'threadManagement.claimReviewerUserIds',
    available: (ctx) =>
      ctx.capabilities.features.thread_management &&
      canEdit(
        ctx,
        'threadManagement.claimReviewerUserIds',
        'threadManagement.claimReviewerRoleIds',
      ),
    summary: (settings, ctx) => {
      const { claimReviewerUserIds: users, claimReviewerRoleIds: roles } =
        settings.threadManagement;
      return users.length || roles.length
        ? ctx.t('summary.claim_reviewers', {
            reviewers: list(
              [...users.map((id) => userLabel(ctx, id)), ...roles.map((id) => roleLabel(ctx, id))],
              ctx,
            ),
          })
        : ctx.t('summary.claim_reviewers_managers');
    },
    read: (settings) => ({
      reviewer_users: [...settings.threadManagement.claimReviewerUserIds],
      reviewer_roles: [...settings.threadManagement.claimReviewerRoleIds],
    }),
    fields: (values, ctx) => [
      userField(
        'reviewer_users',
        ctx.t('field.reviewer_users'),
        ids(values, 'reviewer_users'),
        ctx,
        25,
        ctx.t('claim_reviewer_users_hint'),
      ),
      roleField(
        'reviewer_roles',
        ctx.t('field.reviewer_roles'),
        ids(values, 'reviewer_roles'),
        ctx,
        25,
        ctx.t('claim_reviewer_roles_hint'),
      ),
    ],
    apply: (draft, values) => {
      draft.threadManagement.claimReviewerUserIds = listOf(values, 'reviewer_users');
      draft.threadManagement.claimReviewerRoleIds = listOf(values, 'reviewer_roles');
    },
    roles: [{ field: 'reviewer_roles', editor: false }],
    users: ['reviewer_users'],
  },
];
