/**
 * Whether the copy of the app on a phone is the newest in its store, and where
 * to send people to get a newer one. The stores' builds live in
 * public.app_releases (migration 20261213000200).
 */

export type AppPlatform = 'ios' | 'android';

export type AppRelease = {
  latest_build: number;
  minimum_build: number;
};

/**
 * - current: nothing to say.
 * - behind: a newer build is in the store; worth a gentle mention.
 * - unsupported: this build no longer works; ask them to update before going on.
 *
 * Without a build number (development, the web) or without a release on
 * record, the app is treated as current: a check that cannot be made never
 * gets in anyone's way.
 */
export type ReleaseStatus = 'current' | 'behind' | 'unsupported';

export function releaseStatus(
  build: number | null | undefined,
  release: AppRelease | null | undefined,
): ReleaseStatus {
  if (!build || !Number.isFinite(build) || build <= 0 || !release) return 'current';
  if (build < release.minimum_build) return 'unsupported';
  if (build < release.latest_build) return 'behind';
  return 'current';
}

/** A native build number as the OS reports it ("14"), or null if it is not one. */
export function parseBuild(value: string | null | undefined): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const ANDROID_PACKAGE = 'com.compences.app';
export const APP_STORE_ID = '6830705679';

/** The app's page in its store, as an https link both stores' apps open. */
export function storeUrl(platform: AppPlatform): string {
  return platform === 'ios'
    ? `https://apps.apple.com/app/id${APP_STORE_ID}`
    : `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
}

export function storeName(platform: AppPlatform): string {
  return platform === 'ios' ? 'the App Store' : 'Google Play';
}
