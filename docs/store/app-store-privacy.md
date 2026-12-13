# App Store Connect — privacy

Two separate things, which are easy to confuse:

1. **The privacy nutrition label**, typed into App Store Connect → your app →
   **App Privacy**. Shown to people on the product page.
2. **`PrivacyInfo.xcprivacy`**, generated into the binary from
   `ios.privacyManifests` in `apps/mobile/app.json`. Read by Apple's tooling.

They must agree, and both come from
[`data-collection.md`](./data-collection.md).

## The nutrition label

Apple asks, per data type: is it collected, is it **linked to the user's
identity**, and is it used to **track** them across other companies' apps and
websites.

**Tracking: No, for everything.** There is no ad network, no data broker, no
advertising identifier, and `NSPrivacyTracking` is `false`. Do not enable App
Tracking Transparency; there is nothing to ask for.

### Data Linked to You — used for App Functionality

| Apple category | Type                 | What it actually is                                                                                                                                                |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contact Info   | Name                 | `profiles.full_name`                                                                                                                                               |
| Contact Info   | Email Address        | The sign-in address                                                                                                                                                |
| Contact Info   | Phone Number         | Asked when founding or joining; so the committee can reach you. A marketplace listing carries the number its seller types                                          |
| Contact Info   | Physical Address     | Your society and flat                                                                                                                                              |
| Identifiers    | User ID              | `auth.users.id`                                                                                                                                                    |
| Identifiers    | Device ID            | The push notification token, if you allow notifications; and the random per-install ID the app sends Expo when it checks for an update to itself (`EAS-Client-ID`) |
| Financial Info | Other Financial Info | Contribution amounts and the UPI reference you type in                                                                                                             |
| User Content   | Photos or Videos     | Bills, payment screenshots and marketplace listing photos                                                                                                          |
| User Content   | Other User Content   | Suggestions, comments, announcements, votes, sign-ups, marketplace listings, shop items and reviews, reports you make and who you block                            |
| Usage Data     | Product Interaction  | Only that you tapped Call or WhatsApp on a marketplace listing (`listing_enquiries`), for the seller's count and one review prompt                                 |

Tick **App Functionality** as the purpose for every one of them, and nothing
else. Do not tick Analytics: the app has no analytics.

Apple takes one linked-or-not answer per data type, so Device ID is answered
**linked** once, and that answer covers the Expo update ID too, even though
nothing ties that ID to the account (see `data-collection.md`).

### Data Not Linked to You

| Apple category | Type       | Why it is not linked                                                                                                                           |
| -------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Diagnostics    | Crash Data | Sentry, with `sendDefaultPii: false`, no replay, no traces, and a `beforeSend` that deletes the user object, cookies, bodies and query strings |

### Data Not Collected

Health & Fitness, Location (both kinds), Sensitive Info, Contacts, Browsing
History, Search History, Purchases, Payment Info, Audio Data, Gameplay
Content, Customer Support, Advertising Data, Other Usage Data.

**Payment Info in particular is "not collected", and that is not a
simplification**: there is no gateway in the app. It records that a UPI
payment happened and what reference the payer typed; a card number or a UPI
PIN never reaches it.

## `PrivacyInfo.xcprivacy`

Generated, not hand-written. `ios.privacyManifests` in `apps/mobile/app.json`
is the source; `npx expo prebuild --platform ios` writes
`ios/Compences/PrivacyInfo.xcprivacy` from it.

It should declare the same collected types as the label above. **It does
not yet declare Product Interaction**, which went on the label on 13 December
2026: add `NSPrivacyCollectedDataTypeProductInteraction` (linked, no
tracking, App Functionality) before the next iOS build. Alongside the data
types it lists the **required-reason APIs** used by the libraries in the binary. Apple does not
reliably read the manifests inside static CocoaPods, so the app's own manifest
carries the union of theirs:

| API category     | Reasons                      | Comes from                                                                             |
| ---------------- | ---------------------------- | -------------------------------------------------------------------------------------- |
| `FileTimestamp`  | `C617.1`, `0A2A.1`, `3B52.1` | `expo-file-system`, `expo-application`, AsyncStorage, React Native, Folly, glog, boost |
| `UserDefaults`   | `CA92.1`                     | `expo-constants`, `expo-notifications`, React Native                                   |
| `SystemBootTime` | `35F9.1`                     | `expo-device`, React Native, boost                                                     |
| `DiskSpace`      | `E174.1`, `85F4.1`           | `expo-file-system`                                                                     |

After adding or upgrading a native dependency, re-derive rather than guess:

```
find node_modules -name PrivacyInfo.xcprivacy -not -path '*/.*'
```

and fold anything new into `ios.privacyManifests`. Apple also emails after a
TestFlight or App Store upload naming any reason it still wants.

## The other App Store requirements this app has to meet

- **Account deletion (5.1.1(v))** — in-app at Me → Delete account, and at
  `https://compences.com/delete-account`.
- **Sign in with Apple (4.8)** — required, because Google is the only other
  sign-in (email links are switched off in `sign-in-options.ts`). Implemented
  natively with `expo-apple-authentication` and `signInWithIdToken`, with a
  nonce; the button shows on iOS only. Needs the Apple provider enabled in
  Supabase (Services ID / bundle ID `com.compences.app` as an authorised client
  ID) and the Sign in with Apple capability on the App ID (`usesAppleSignIn`
  in `app.json` adds the entitlement).
- **Revoking Apple tokens on deletion (5.1.1(v))** — done in code. At Apple
  sign-in the phone posts the sheet's authorization code to
  `/api/account/apple/link`; the server exchanges it and keeps the refresh
  token in `apple_refresh_tokens` (service-role only). Deleting the account
  calls `/api/account/apple/revoke` (phone) or `revokeAppleToken` (web) first,
  which revokes it at Apple. It needs `APPLE_TEAM_ID`, `APPLE_KEY_ID` and
  `APPLE_PRIVATE_KEY` set on the web deployment; unset, revocation silently
  does nothing. Accounts created before this shipped have no stored token.
  If Apple is unreachable the deletion still goes ahead.
- **Age rating** — 18+. The Terms require it and the Privacy Policy says so.
- **`ITSAppUsesNonExemptEncryption: false`** — already set in `app.json`. True:
  the app uses HTTPS and nothing else.
