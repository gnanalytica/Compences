import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import { startActivityAsync } from 'expo-intent-launcher';
import * as Updates from 'expo-updates';
import { useQuery } from '@tanstack/react-query';
import {
  parseBuild,
  releaseStatus,
  storeUrl,
  type AppPlatform,
  type ReleaseStatus,
} from '@compences/core';
import { supabase } from './supabase';

/**
 * Keeping the app up to date, two ways:
 *
 * - Store builds. public.app_releases says which build is newest in each
 *   store and which is the oldest that still works. Behind: a card on Home
 *   (UpdateCard). Older than the oldest that works: a screen in front of
 *   everything (UpdateGate). Both open the store.
 * - Over-the-air updates (EAS Update). Changes to the app's own code arrive
 *   without a store visit: checked at launch by expo-updates itself, and again
 *   when the app comes back to the front. A downloaded update is used from the
 *   next launch; the Home card offers to restart into it sooner.
 */

/** This copy's build number (Android versionCode, iOS CFBundleVersion). */
export const nativeBuild = parseBuild(Application.nativeBuildVersion);
/**
 * The build to record against this phone's push token: only a build made by
 * EAS for a channel. A local or development build carries a made-up number
 * (usually 1) that would mark the phone as behind forever.
 */
export const reportedBuild = !__DEV__ && Updates.channel ? nativeBuild : null;
/** The name people see in the store, such as 1.0.0. */
export const nativeVersion = Application.nativeApplicationVersion;

export const appPlatform: AppPlatform | null =
  Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null;

/** Whether this copy of the app is the newest in its store. */
export function useAppRelease(): {
  status: ReleaseStatus;
  latestBuild: number | null;
} {
  const query = useQuery({
    queryKey: ['app-release', appPlatform],
    // Development builds carry a made-up build number; never nag them.
    enabled: appPlatform !== null && !__DEV__,
    staleTime: 60 * 60 * 1000,
    // Look again when the app comes back to the front (once the hour is up),
    // so someone who leaves it open for days still hears about a release.
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('app_releases')
        .select('latest_build, minimum_build')
        .eq('platform', appPlatform!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  // Offline, or the read failed: say nothing rather than block anyone.
  return {
    status: releaseStatus(nativeBuild, query.data),
    latestBuild: query.data?.latest_build ?? null,
  };
}

/** Opens this app's page in its store. */
export async function openStore(): Promise<void> {
  if (!appPlatform) return;
  const url = storeUrl(appPlatform);
  if (appPlatform === 'android') {
    try {
      // Straight into the Play Store app rather than a "open with" chooser.
      await startActivityAsync('android.intent.action.VIEW', {
        data: url,
        packageName: 'com.android.vending',
      });
      return;
    } catch {
      // No Play Store on this phone: the web page still works.
    }
  }
  await Linking.openURL(url).catch(() => undefined);
}

const DISMISSED_KEY = 'compences.update-card-dismissed-build';

/**
 * "Not now" on the Home card, remembered per release: the card stays away
 * until a newer build than the one dismissed is in the store.
 */
export function useUpdateCardDismissal(latestBuild: number | null) {
  const [dismissedBuild, setDismissedBuild] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    AsyncStorage.getItem(DISMISSED_KEY)
      .then((value) => setDismissedBuild(parseBuild(value)))
      .catch(() => setDismissedBuild(null));
  }, []);

  const dismiss = useCallback(() => {
    if (!latestBuild) return;
    setDismissedBuild(latestBuild);
    void AsyncStorage.setItem(DISMISSED_KEY, String(latestBuild)).catch(() => undefined);
  }, [latestBuild]);

  // Until storage has answered, treat it as dismissed so the card never flashes.
  const dismissed =
    dismissedBuild === undefined ||
    (latestBuild !== null && dismissedBuild !== null && dismissedBuild >= latestBuild);
  return { dismissed, dismiss };
}

/** Over-the-air updates only exist in store and preview builds. */
export const otaEnabled = !__DEV__ && Updates.isEnabled;

// Coming back to the front often should not mean asking every time.
const OTA_CHECK_EVERY_MS = 30 * 60 * 1000;

/**
 * Looks for an over-the-air update when the app comes back to the front, and
 * downloads it if there is one. It is not applied here: reloading under
 * someone mid-payment (say, back from their UPI app) would lose their place.
 * It is used from the next launch, or sooner if they tap Restart on Home.
 */
export function useOverTheAirUpdates() {
  useEffect(() => {
    if (!otaEnabled) return;
    // expo-updates has just checked at launch.
    let lastCheck = Date.now();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || Date.now() - lastCheck < OTA_CHECK_EVERY_MS) return;
      lastCheck = Date.now();
      void (async () => {
        try {
          const result = await Updates.checkForUpdateAsync();
          if (result.isAvailable) await Updates.fetchUpdateAsync();
        } catch {
          // Offline, or the update server is unreachable: try again later.
        }
      })();
    });
    return () => subscription.remove();
  }, []);
}

/** Whether a downloaded over-the-air update is waiting for a restart. */
export function useOverTheAirUpdatePending(): boolean {
  const { isUpdatePending } = Updates.useUpdates();
  return otaEnabled && isUpdatePending;
}

export async function restartIntoUpdate(): Promise<void> {
  try {
    await Updates.reloadAsync();
  } catch {
    // Nothing to restart into after all; the next launch picks it up.
  }
}
