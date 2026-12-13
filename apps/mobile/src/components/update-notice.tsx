import { useEffect } from 'react';
import { Image, Modal, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { storeName } from '@compences/core';
import {
  appPlatform,
  nativeBuild,
  nativeVersion,
  openStore,
  restartIntoUpdate,
  useAppRelease,
  useOverTheAirUpdatePending,
  useUpdateCardDismissal,
} from '../lib/app-release';
import { useTheme } from '../lib/use-theme';
import { spacing } from '../lib/theme';
import { Body, Button, Caption, Card, Heading, Title } from './ui';

const store = appPlatform ? storeName(appPlatform) : 'the store';

/**
 * On Home: a newer version is ready to restart into, or is in the store.
 * Renders nothing when the app is up to date, or the person said not now.
 */
export function UpdateCard() {
  const { status, latestBuild } = useAppRelease();
  const pending = useOverTheAirUpdatePending();
  const { dismissed, dismiss } = useUpdateCardDismissal(latestBuild);

  if (pending) {
    return (
      <Card style={{ gap: spacing.sm }}>
        <Heading>A newer version is ready</Heading>
        <Body muted>It has downloaded. Restart now to use it, or it starts next time.</Body>
        <Button label="Restart now" variant="secondary" onPress={() => void restartIntoUpdate()} />
      </Card>
    );
  }

  if (status !== 'behind' || dismissed) return null;
  return (
    <Card style={{ gap: spacing.sm }}>
      <Heading>A newer version of Compences</Heading>
      <Body muted>It is in {store}. Updating takes a minute and keeps everything you have.</Body>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}>
          <Button label="Update" onPress={() => void openStore()} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Not now" variant="secondary" onPress={dismiss} />
        </View>
      </View>
    </Card>
  );
}

/**
 * In front of everything, signed in or not, when this build is older than
 * the oldest that still works. Its own window, so it also covers the payment
 * sheet and any other pop-up, and screen readers stop there. The screens
 * underneath stay mounted, so links and notifications still land once they
 * have updated.
 */
export function UpdateGate() {
  const { status } = useAppRelease();
  const blocked = status === 'unsupported';

  // Close anything already presented over the stack, such as the payment
  // sheet, so nothing is left open behind the gate.
  useEffect(() => {
    if (blocked && router.canDismiss()) router.dismissAll();
  }, [blocked]);

  return (
    <Modal
      visible={blocked}
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      // Back on Android must not close it: there is nothing usable behind it.
      onRequestClose={() => undefined}
    >
      <UpdateDetails edgeToEdge />
    </Modal>
  );
}

/**
 * The update screen: what this copy is, and the way to the newest.
 * edgeToEdge: drawn without a header (the gate), so it keeps clear of the
 * status bar and home indicator itself.
 */
export function UpdateDetails({ edgeToEdge = false }: { edgeToEdge?: boolean }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { status } = useAppRelease();
  const pending = useOverTheAirUpdatePending();

  const { title, body } =
    status === 'unsupported'
      ? {
          title: 'Time to update',
          body: `This version of Compences no longer works with your society's information. The new one is free in ${store} and keeps everything you have.`,
        }
      : status === 'behind'
        ? {
            title: 'A newer version is out',
            body: `Get it from ${store}. Updating takes a minute and keeps everything you have.`,
          }
        : pending
          ? {
              title: 'A newer version is ready',
              body: 'It has downloaded. Restart now to use it, or it starts next time.',
            }
          : { title: 'You are up to date', body: 'This is the newest version of Compences.' };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: 'center',
        padding: spacing.xl,
        paddingTop: (edgeToEdge ? insets.top : 0) + spacing.xl,
        paddingBottom: (edgeToEdge ? insets.bottom : 0) + spacing.xl,
        gap: spacing.lg,
      }}
    >
      <Image
        source={require('../../assets/icon.png')}
        style={{ width: 56, height: 56, borderRadius: 14 }}
        accessibilityIgnoresInvertColors
      />
      <View style={{ gap: spacing.sm }}>
        <Title>{title}</Title>
        <Body muted>{body}</Body>
      </View>
      {status === 'current' && pending ? (
        <Button label="Restart now" onPress={() => void restartIntoUpdate()} />
      ) : status !== 'current' ? (
        <Button label={`Open ${store}`} onPress={() => void openStore()} />
      ) : null}
      {nativeVersion ? (
        <Caption>
          Version {nativeVersion}
          {nativeBuild ? ` (build ${nativeBuild})` : ''}
        </Caption>
      ) : null}
    </ScrollView>
  );
}
