/**
 * Plugin barrel.
 *
 * Bot composition roots import from this barrel via the `@plugins`
 * alias so a `bot.use(createAutoReplyPlugin(...))` line stays a single readable
 * statement. Internal plugin modules continue to import each other by
 * relative path; only the public-facing plugin exports surface here.
 */
export { createAutoReplyPlugin } from './auto-reply';
export { createGuildEventsPlugin } from './guild-events';
export { createGiveawayPlugin } from './giveaway';
export { createModerationVotePlugin } from './moderation-vote';
export { createAnnouncementPlugin } from './announcement';
export { createTempRolePlugin } from './temp-role';
export { createActivityPlugin } from './activity';
export { createMessageBackupPlugin } from './message-backup';
export { createLlmChatPlugin } from './llm-chat';
export { createEarthquakePlugin } from './earthquake';
export { createLlmAutoReplyPlugin } from './llm-auto-reply';
export { createReplyWithdrawalPlugin } from './reply-withdrawal';
export { createSocialLinkPreviewPlugin } from './social-link-preview';
export { createIdentitySyncPlugin } from './identity-sync';
export { createSocialFeedPlugin } from './social-feed';
export { createBugReportPlugin } from './bug-report';
export { createDbInspectPlugin } from './db-inspect';
export { createNotificationRelayPlugin } from './notification-relay';
export { createProfileRotationPlugin } from './profile-rotation';
export { createOpsDigestPlugin } from './ops-digest';
export { createUsagePlugin } from './usage';
