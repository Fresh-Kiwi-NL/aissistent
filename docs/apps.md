# The Android and Apple apps

Both apps contain the client from `web/`, in a shell made with [Capacitor](https://capacitorjs.com). They connect to your own server, keep recording a meeting while the screen is off, and get native notifications through Firebase.

Only notifications need Firebase. Without it, skip steps 1, 2 and 5; everything else in the apps works.

You need:

| For | What | Cost |
|---|---|---|
| Notifications, on both | A Firebase project | Free |
| iPhone and iPad | An Apple Developer Program membership, because Apple allows notifications only with one | Paid, per year |
| Building either app yourself | Node 24 or newer | |
| Building the iPhone app | A Mac with Xcode 27 or newer | |
| Building the Android app | Nothing: GitHub can build it. Or Android Studio 2026.1.4 or newer | |

Your server needs an https address, see "Use it on your phone" in the [README](../README.md). The apps refuse plain http.

Apple also delivers for Firebase, so the iPhone needs both accounts.

## 1. Make the Firebase project

1. Create a project in the [Firebase console](https://console.firebase.google.com). Google Analytics is not needed.
2. Add an Android app with package name `app.aissistent`. Download `google-services.json` and put it in `web/android/app/`.
3. For iPhone, add an Apple app with bundle ID `app.aissistent`. Download `GoogleService-Info.plist` and put it in `web/ios/App/App/`.

Skip the steps in which the console wants you to change code; that is done.

These two files tell the app which Firebase project it belongs to. Git ignores them, so your project does not end up in the public code. If GitHub should build the Android app, open Settings, Secrets and variables, Actions in your copy of the repository, and add a repository secret `GOOGLE_SERVICES_JSON` with the content of `google-services.json`.

Another ID than `app.aissistent` is possible, and necessary if Apple says it is taken. Change it in `web/capacitor.config.ts`, `web/android/app/build.gradle` (`applicationId`) and in Xcode under Signing & Capabilities, and use the same one in Firebase.

## 2. Give your server the key

This file **is** secret: with it, anyone can send notifications to your phone.

1. In the Firebase console, open Project settings, Service accounts, and choose "Generate new private key".
2. Save it on your server as `secrets/firebase.json`, next to `compose.yaml`. Git ignores that folder. Make it readable for the container: `chmod 644 secrets/firebase.json`.
3. Set `FCM_SERVICE_ACCOUNT=/secrets/firebase.json` in `.env` and run `docker compose up -d --build`.

## 3. Android

**Built by GitHub:** in your own copy of the repository, open Actions, Apps, "Run workflow". When it is done, download `aissistent-android` at the bottom of the page of that run, unzip it and open the APK on your phone. Each build on GitHub is signed with a new temporary key, so remove the old app before you install a newer one; you then sign in again.

**Built on your computer,** with the phone connected and USB debugging on. Newer builds install over older ones:

```sh
cd web
npm ci && npm run build && npx cap sync android
cd android && ./gradlew installDebug
```

The phone needs Google Play services, because Firebase delivers through them.

## 4. iPhone and iPad

1. In your [Apple Developer account](https://developer.apple.com/account/resources/authkeys/list), create a key with Apple Push Notifications service (APNs) switched on. You can download the `.p8` file only once.
2. In the Firebase console, open Project settings, Cloud Messaging, and upload that file as APNs authentication key for the Apple app. It asks for the key ID and your team ID.
3. On the Mac:

   ```sh
   cd web
   npm ci && npm run build && npx cap sync ios
   npx cap open ios
   ```

4. In Xcode, select the App target and choose your team under Signing & Capabilities. Push Notifications is already in the list.
5. Connect the iPhone, select it at the top and press Run.

## 5. Turn it on

Open the app, enter the address of your server and your password. Then go to Settings, Notifications and check-ins, and switch on "On this device". "Send a test" sends one after five seconds, so that you can lock the phone. When something is wrong, the reason appears there:

| What you see | What it means |
|---|---|
| Your server has no Firebase key yet | Step 2 is not done |
| Firebase could not register this phone | The app was built without the file from step 1, or the phone has no Google Play services |
| Firebase answered with status 401, about APNs | The Apple key from step 4 is missing or wrong in Firebase |
| Firebase answered with status 403 | The key from step 2 belongs to another Firebase project than the app |

## Recording with the screen off

Start a recording under Tasks, Meetings. After that you can lock the phone or open another app. Android shows a notification for as long as the recording lasts; it asks for permission the first time, and the recording also goes on when you refuse. An iPhone shows its orange microphone dot.

Closing the app, by swiping it away, ends the recording. What was recorded until then is on your server, and you can have it written out under Meetings. A phone call can take the microphone away for a while.

Some Android phones stop apps in the background to save power, also when they are recording. If that happens, set the battery use of this app to unrestricted in the settings of the phone.

## What Google and Apple can see

The title and the first 300 characters of the text of each notification, because Firebase does not encrypt them end to end. Notifications in the browser are encrypted. Nothing goes to Firebase before you turn notifications on in the app.

## After a change in the client

Build and install the app again; updating the server does not update the apps. `npm run build && npx cap sync` in `web/` copies the new client into both projects.

Downloading files from inside the apps does not work yet. Use the browser for that.
