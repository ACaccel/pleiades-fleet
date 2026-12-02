import { describe, expect, it } from 'vitest';
import { defaultGuildSettings } from '../../../../src/core/guild-settings';
import {
  readSettingsPath,
  settingsPathsOverlap,
  writeSettingsPath,
} from '../../../../src/application/guild-settings/paths';
import { fullCapabilities } from '../../../fixtures/settings-panel';

describe('settings paths', () => {
  it('reads and writes leaf values without sharing references', () => {
    const settings = defaultGuildSettings(fullCapabilities);
    const ids = ['555555555555555555'];
    writeSettingsPath(settings, 'features.talk.channelIds', ids);
    ids.push('555555555555555556');
    expect(readSettingsPath(settings, 'features.talk.channelIds')).toEqual(['555555555555555555']);
    expect(readSettingsPath(settings, 'features.missing.enabled')).toBeUndefined();
  });
  it('rejects paths that do not name a field', () => {
    const settings = defaultGuildSettings(fullCapabilities);
    expect(() => writeSettingsPath(settings, 'missing.section.value', 1)).toThrow(TypeError);
  });
  it('treats a containing path as overlapping', () => {
    expect(settingsPathsOverlap('autoReply.dice', 'autoReply.dice')).toBe(true);
    expect(settingsPathsOverlap('features.talk', 'features.talk.mode')).toBe(true);
    expect(settingsPathsOverlap('features.talk.mode', 'features.talk')).toBe(true);
    expect(settingsPathsOverlap('features.talk', 'features.talkative')).toBe(false);
  });
});
