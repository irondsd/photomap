# Photomap Sync

An Android app that sends the photos and videos on your phone to [Photomap](../README.md#phone-sync) over wifi. It reads the phone's media library directly, with the media-location permission, so files arrive as originals with their GPS intact. A web page can't do that, because the browser's photo picker strips locations.

Built with Expo (SDK 58). It's a standalone project with its own dependencies; run everything below from `mobile/`.

## Setup (once)

You need a JDK 17 and the Android SDK:

```bash
brew install --cask zulu@17 android-commandlinetools
```

```bash
yes | sdkmanager --licenses
```

```bash
sdkmanager "platform-tools" "platforms;android-37" "build-tools;37.0.0" "ndk;27.1.12297006"
```

These versions come from `node_modules/react-native/gradle/libs.versions.toml`. Gradle downloads any it's missing once the licenses are accepted.

Then add to your shell profile:

```bash
export JAVA_HOME=/Library/Java/JavaVirtualMachines/zulu-17.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
```

Installing Android Studio instead works too (it includes both). Set `ANDROID_HOME=~/Library/Android/sdk` in that case.

On the phone, enable **Developer options → USB debugging**, connect it, and accept the prompt. `adb devices` should list it.

## Run

```bash
bun install
bun run android                 # debug build on the connected phone, with live reload from this Mac
bun run android:release         # standalone build that runs without the Mac
```

The app won't run in Expo Go, which doesn't have full media library access on Android. The commands above build it with your local SDK. `android/` is generated on each build and isn't checked in. Configure native settings in `app.json`.

## Android background sync

Rebuild the app after changing the local Expo module in `modules/photomap-sync-service`. A JavaScript reload alone cannot install the service.

An automatic or manual sync started in Photomap can continue after you press Home or lock the screen. Keep the phone connected to the computer's wifi. On Android 13 and later, enable Photomap notifications in system settings if you want a shortcut back to sync progress. Sync also works with notifications off.

The service runs only for the current sync. If Android stops it at the background time limit, reopen Photomap and tap Sync to send the remaining files. Force-stopping the app or removing it from Recents ends that active sync.

In the Android app, open Library → Phone sync to turn on **Sync once a day** and save a time. The schedule is off by default and uses the phone's local time. It runs on wifi only, and Android can defer it. **Skip if battery is below 20%** applies to scheduled runs only. A force-stopped app needs to be opened again before Android can run its jobs.

If the computer doesn't answer or the connection drops, the run tries again after 15 minutes, then at doubling intervals until the next day's run. How the last one went shows under the schedule, and after three failed days in a row the app posts a notification.

Android gives a scheduled run 10 minutes or a little more, so it sends photos first, then videos from the shortest. A video too long for that needs the app opened, or its battery use set to **Unrestricted** in Android's settings, which lets a scheduled run continue as a foreground service.

To check a release build on a phone, queue several new files including a large video. Press Home during the first upload and verify on the computer that later files arrive before reopening Photomap. Repeat with an automatic sync and a locked screen. Reopen mid-transfer to check that progress continues without restarting. Check that Stop, completion, and a lost connection all clear the service with `adb shell dumpsys activity services dev.photomap.sync`.

## Checks

```bash
bun test              # sync engine, daily runs, pairing, formatting
bun run test:android  # the schedule's dates and outcomes, in Kotlin; needs android/ from a build
bun run typecheck
bun run doctor        # expo-doctor: SDK-compatible dependency versions
```

`src/protocol.ts` is a copy of the server's `src/sync/protocol.ts`, and a server test fails if they differ. Change both together.
