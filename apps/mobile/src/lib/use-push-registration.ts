import { useEffect } from 'react';
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { supabase } from './supabase';
import { nativeVersion, reportedBuild } from './app-release';

/**
 * Registers this device for push, once the user is signed in.
 *
 * Deliberately quiet: a resident who declines notifications, or runs the app
 * in a simulator, should see no error — they simply do not get pushes. The
 * token is upserted so reinstalls and token rotations do not pile up rows.
 */
export function usePushRegistration(userId: string | null) {
  useEffect(() => {
    if (!userId) return;

    let cancelled = false;

    const register = async () => {
      // Push needs real hardware; simulators have no token to hand out.
      if (!Device.isDevice) return;

      const { status: existing } = await Notifications.getPermissionsAsync();
      let status = existing;
      if (status !== 'granted') {
        const requested = await Notifications.requestPermissionsAsync();
        status = requested.status;
      }
      if (status !== 'granted' || cancelled) return;

      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'Community updates',
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }

      const projectId =
        Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
      if (!projectId) return;

      try {
        const token = await Notifications.getExpoPushTokenAsync({ projectId });
        if (cancelled) return;

        const platform = Platform.OS === 'ios' ? 'ios' : 'android';
        const appVersion = nativeVersion ?? Constants.expoConfig?.version ?? null;
        // Whoever is signed in on this phone now owns its token, with the
        // build it runs, so an update note reaches only phones that are behind
        // (1213.0200).
        const { error } = await supabase.rpc('register_push_token', {
          p_token: token.data,
          p_platform: platform,
          p_app_version: appVersion ?? '',
          p_native_build: reportedBuild ?? 0,
        });
        if (error && !cancelled) {
          // A server without that function yet: register the old way.
          await supabase.from('device_push_tokens').upsert(
            {
              user_id: userId,
              token: token.data,
              platform,
              app_version: appVersion,
              last_seen_at: new Date().toISOString(),
            },
            { onConflict: 'token' },
          );
        }
      } catch {
        // A missing EAS project or a revoked permission both land here. Neither
        // is worth interrupting the user over.
      }
    };

    void register();
    return () => {
      cancelled = true;
    };
  }, [userId]);
}
