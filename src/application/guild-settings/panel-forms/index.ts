/**
 * Settings forms: one modal each, at most five fields, saved on submit.
 *
 * A form reads current settings into raw values, renders fields from raw
 * values (current or previously submitted) and applies submitted values to
 * a settings copy. Every form is reachable from exactly one panel entry or
 * feature-page group (see `panel-registry.ts`); each section's forms live in
 * their own module here.
 */
import { FEATURES } from '../../../core/guild-settings';
import { announcementForms } from './announcements';
import { autoReplyForms } from './auto-reply';
import type { SettingsForm } from './common';
import { earthquakeForms } from './earthquake';
import { entertainmentForms } from './entertainment';
import { personaForms } from './personas';
import { profileRotationForms } from './profile-rotation';
import { scopeForm } from './scope';
import { serverForms } from './server';
import { socialForms } from './social-preview';
import { threadManagementForms } from './thread-management';
import { voteForms } from './votes';

export { FEATURE_DESTINATIONS, referencedImages, scopeSummary, type SettingsForm } from './common';

const FORMS: ReadonlyMap<string, SettingsForm> = new Map(
  [
    ...FEATURES.map(scopeForm),
    ...autoReplyForms(),
    ...socialForms(),
    ...entertainmentForms(),
    ...voteForms('moderationVote', 'moderation'),
    ...voteForms('threadVote', 'thread_vote'),
    ...announcementForms(),
    ...threadManagementForms(),
    ...earthquakeForms(),
    ...personaForms(),
    ...profileRotationForms(),
    ...serverForms(),
  ].map((form) => [form.id, form]),
);

/** The form with `id`, or `undefined` for an unknown or forged identifier. */
export const settingsForm = (id: string): SettingsForm | undefined => FORMS.get(id);
