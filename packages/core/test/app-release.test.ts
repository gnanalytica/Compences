import { describe, expect, it } from 'vitest';
import { parseBuild, releaseStatus, storeName, storeUrl } from '../src/app-release';
import {
  notificationAppRoute,
  notificationWebPath,
  pushTokensFor,
  type PushDevice,
} from '../src/notifications';

describe('releaseStatus', () => {
  const release = { latest_build: 14, minimum_build: 12 };

  it('says nothing to a phone on the newest build, or a newer one being tested', () => {
    expect(releaseStatus(14, release)).toBe('current');
    expect(releaseStatus(15, release)).toBe('current');
  });

  it('mentions a newer build to a phone that is behind but still works', () => {
    expect(releaseStatus(13, release)).toBe('behind');
    expect(releaseStatus(12, release)).toBe('behind');
  });

  it('asks a phone older than the oldest that works to update', () => {
    expect(releaseStatus(11, release)).toBe('unsupported');
  });

  it('never gets in the way when it cannot tell', () => {
    expect(releaseStatus(null, release)).toBe('current');
    expect(releaseStatus(undefined, release)).toBe('current');
    expect(releaseStatus(0, release)).toBe('current');
    expect(releaseStatus(Number.NaN, release)).toBe('current');
    expect(releaseStatus(3, null)).toBe('current');
  });

  it('treats a minimum of 0 as every build still working', () => {
    expect(releaseStatus(1, { latest_build: 14, minimum_build: 0 })).toBe('behind');
  });
});

describe('parseBuild', () => {
  it('reads the build number the OS reports', () => {
    expect(parseBuild('14')).toBe(14);
    expect(parseBuild(' 7 ')).toBe(7);
  });

  it('refuses anything that is not a whole positive number', () => {
    expect(parseBuild(null)).toBeNull();
    expect(parseBuild('')).toBeNull();
    expect(parseBuild('0')).toBeNull();
    expect(parseBuild('1.0.0')).toBeNull();
    expect(parseBuild('-3')).toBeNull();
    expect(parseBuild('99999999999999999999')).toBeNull();
  });
});

describe('stores', () => {
  it('links to each store page', () => {
    expect(storeUrl('android')).toBe(
      'https://play.google.com/store/apps/details?id=com.compences.app',
    );
    expect(storeUrl('ios')).toBe('https://apps.apple.com/app/id6830705679');
    expect(storeName('ios')).toBe('the App Store');
    expect(storeName('android')).toBe('Google Play');
  });
});

describe('update notes', () => {
  it('open the update screen in the app, and nothing in particular on the web', () => {
    expect(notificationAppRoute({ screen: 'app_update', platform: 'android', build: 14 })).toBe(
      '/update',
    );
    expect(notificationWebPath({ screen: 'app_update', community_slug: 'wc' })).toBe('/app');
  });

  const devices: PushDevice[] = [
    { token: 'old-android', platform: 'android', native_build: 12 },
    { token: 'new-android', platform: 'android', native_build: 14 },
    { token: 'unknown-android', platform: 'android', native_build: null },
    { token: 'old-iphone', platform: 'ios', native_build: 3 },
  ];

  it('go only to that platform’s phones still behind, counting an unknown build as behind', () => {
    expect(
      pushTokensFor({ screen: 'app_update', platform: 'android', build: 14 }, devices),
    ).toEqual(['old-android', 'unknown-android']);
    expect(pushTokensFor({ screen: 'app_update', platform: 'ios', build: 4 }, devices)).toEqual([
      'old-iphone',
    ]);
    expect(
      pushTokensFor({ screen: 'app_update', platform: 'android', build: '14' }, devices),
    ).toEqual(['old-android', 'unknown-android']);
  });

  it('go nowhere when the note does not say which build', () => {
    expect(pushTokensFor({ screen: 'app_update', platform: 'android' }, devices)).toEqual([]);
  });

  it('leave every other note going to every phone', () => {
    expect(pushTokensFor({ screen: 'money', community_slug: 'wc' }, devices)).toEqual([
      'old-android',
      'new-android',
      'unknown-android',
      'old-iphone',
    ]);
    expect(pushTokensFor(null, devices)).toHaveLength(4);
  });
});
