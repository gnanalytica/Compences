import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { normalisePhone } from '@compences/core';
import { useAppRelease } from '../lib/app-release';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { useTheme } from '../lib/use-theme';
import { spacing } from '../lib/theme';
import { Body, Button, Input, Title } from './ui';
import { ErrorText } from './admin-ui';

/**
 * In front of everything for a member whose profile has no phone number.
 *
 * Joining by invite code never asked for one, and the phone app's join form
 * used to send a number the database could not read, so some members have
 * none. Field Companion finds residents by phone, and the committee reaches
 * them by it. This asks once, and goes away the moment one is saved.
 *
 * Only the app asks. The database still accepts a profile with no phone, so
 * an older build that never shows this keeps working exactly as before. And
 * it only shows when my_contact() positively said "no phone": a failed read
 * leaves the app open rather than locking everybody out. Deleting the account
 * stays reachable, as both stores require.
 */
export function PhoneGate() {
  const { user, memberships, loading, hasPhone, refresh, signOut } = useAuth();
  const pathname = usePathname();
  const { status } = useAppRelease();
  const visible =
    !loading &&
    // A build too old to work shows UpdateGate instead; one gate at a time.
    status !== 'unsupported' &&
    Boolean(user) &&
    memberships.length > 0 &&
    hasPhone === false &&
    pathname !== '/delete-account';

  // Close anything already presented over the stack, such as Contribute, so
  // nothing is left open behind the step.
  useEffect(() => {
    if (visible && router.canDismiss()) router.dismissAll();
  }, [visible]);

  return (
    <Modal
      visible={visible}
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      // Back on Android must not close it: this step is required.
      onRequestClose={() => undefined}
    >
      {visible && user ? (
        <PhoneForm userId={user.id} onSaved={refresh} onSignOut={signOut} />
      ) : null}
    </Modal>
  );
}

function PhoneForm({
  userId,
  onSaved,
  onSignOut,
}: {
  userId: string;
  onSaved: () => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const e164 = normalisePhone(phone);
    if (!e164) {
      setError('Enter a 10-digit mobile number, or the full number with its country code.');
      return;
    }
    setBusy(true);
    setError(null);
    // No .select() after the update: the phone column is not readable by
    // clients (0918.0100), and asking for it back would fail the request.
    const { error: updateError } = await supabase
      .from('profiles')
      .update({ phone: e164 })
      .eq('id', userId);
    if (updateError) {
      setBusy(false);
      setError('We could not save that number. Please try again.');
      return;
    }
    await onSaved();
    setBusy(false);
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.surface }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: spacing.xl,
          paddingTop: insets.top + spacing.xl,
          paddingBottom: insets.bottom + spacing.xl,
          gap: spacing.lg,
        }}
      >
        <View style={{ gap: spacing.sm }}>
          <Title>Your phone number</Title>
          <Body muted>
            Your society uses it to reach you, and so does its WhatsApp assistant. Only the
            committee and staff can see it.
          </Body>
        </View>
        <Input
          label="Mobile number"
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          placeholder="98765 43210"
          onSubmitEditing={() => void save()}
        />
        <ErrorText message={error} />
        <Button label="Save and continue" onPress={() => void save()} loading={busy} />
        <Button label="Sign out" variant="secondary" onPress={() => void onSignOut()} />
        <Button
          label="Delete my account instead"
          variant="secondary"
          onPress={() => router.push('/delete-account')}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
