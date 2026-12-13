# Keeping phones up to date

Three tools. They only reach phones that are running the first store build that includes them. The Play builds up to 13 and App Store builds up to 4 have none of them.

## 1. Over-the-air updates (EAS Update)

Use these for changes to the app's own code, with no new native library and no app.json change. Residents get them the next time they open the app, with no store visit and no review.

```bash
cd apps/mobile
npx expo-updates fingerprint:generate --platform android   # must match the live build's runtime
eas update --channel production --environment production --clear-cache --message "What changed"
```

- **Runtime match.** The runtime is a fingerprint of the native side. An update reaches only the builds with the same fingerprint, so publish from a checkout of the code that store build was made from (plus your JS fix). Compare the fingerprint with the runtime version of the live build on expo.dev under Builds. If it differs, the update reaches nobody: it needs a store build.
- **Stale local folders.** Delete a leftover local `apps/mobile/ios` or `apps/mobile/android` folder first. Both are generated and git-ignored, and they can change the fingerprint.
- **Wrong backend.** `--environment production` and `--clear-cache` keep a local or cached backend address out of the bundle. Before publishing, `grep -o "supabase.co\|localhost:54321" dist/_expo/static/js/*/*.hbc` should find only `supabase.co`.
- **Sentry.** If crash reporting is on (`EXPO_PUBLIC_SENTRY_DSN` is set), upload the update's source maps afterwards: `npx sentry-expo-upload-sourcemaps dist`.
- **Rollback.** `eas update:rollback` takes an update back out.

## 2. "A newer version" card and the "Time to update" screen

The table `public.app_releases` holds one row per store:

- **`latest_build`** is the newest build people can install. Phones on an older build see a card on Home ("A newer version of Compences", with **Update** and **Not now**). "Not now" hides it until the next release.
- **`minimum_build`** is the oldest build that still works. Phones below it get a full screen they cannot leave, "Time to update", even when signed out. The default is 0, meaning every build still works.

After a release is **live for everyone** (100% rollout on Play, released on the App Store, not just approved):

```sql
update public.app_releases set latest_build = 14 where platform = 'android';
```

Raise `minimum_build` only for a change that breaks old builds, and only once the new build has been out for a while. Never raise either number before the build can be installed, or people are sent to a store page with no Update button. The App Store reviewer runs the new build, which is never behind, so they do not see either.

Build numbers are on the Play Console's App bundle explorer (version code) and on App Store Connect under TestFlight (build). `eas build:list` also counts builds that never reached a store.

## 3. "Compences has an update" push

Once `latest_build` is raised, run this from the SQL editor (it runs as the service role):

```sql
select app.send_update_push('android');   -- or 'ios'
```

- **Who gets it.** Each person with a phone on that platform that is behind gets one push, sent only to their phones that are behind. Running it again sends nothing new, and the next release tells them again. Phones that registered before build 14 never reported a build, so they all count as behind.
- **Timing.** The notes are sent after any society news waiting to go out, 200 at a time, every five minutes. That is plenty for a few thousand people. Notes still unsent after 24 hours are dropped.
- **Inbox.** It does not appear in the app's inbox or unread count; it is for the lock screen only.

## Order for a release that needs a migration

1. Apply the migration to the production database.
2. Deploy the website.
3. Submit the store build.
4. Once it is live, raise `latest_build` and send the push.
