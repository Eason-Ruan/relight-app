# Relight Product App

`LightStudioRN/` contains the product app. It uses the business services and the native `modules/spatial-relight/` module in this repository. A single checkout is enough to build it. In Xcode, open `LightStudioRN/ios/app.xcworkspace` and select the `app` scheme. The root `ios/Relight.xcworkspace` belongs to the technical demo.

## 1. Prepare your Mac and download the model

Use macOS with the full Xcode installation, Xcode Command Line Tools, and the Metal Toolchain. Use Node **26.11.1**, pnpm **11.25.0**, Ruby **3.4.11** via rbenv, and Bundler **2.6.9**. The root `Gemfile.lock` pins the CocoaPods version. Run the commands below from the repository root.

Check that Xcode is selected and the Metal compiler can run. If Metal reports a missing toolchain, run `xcodebuild -downloadComponent MetalToolchain` and try again.

```sh
xcodebuild -version
xcrun --toolchain Metal --sdk iphoneos metal --version
rbenv version
```

```sh
pnpm install --frozen-lockfile
pnpm app:install
rbenv exec gem install bundler -v 2.6.9
rbenv exec bundle install
npm --prefix LightStudioRN run models:fetch
```

`pnpm app:install` uses the product's `package-lock.json`. The root install uses `pnpm-lock.yaml`. If your npm mirror is unreachable, prefix each install command with `npm_config_registry=https://registry.npmjs.org` to use the same lockfiles with the public registry.

The product model command downloads and verifies Apple Depth Anything V2 Small F16 from the public Hugging Face repository. The build bundles the model with the Metal shaders. Use the root `pnpm models:fetch` command to prepare the technical demo's comparison models. The DA3 download requires access to a private GitHub Release.

## 2. Configure sign-in, generate the iOS project, and install Pods

**First launch requires email sign-in.** Use the team's backend and a test account, or set up your own API. An existing account can sign in with a password. Email-code sign-in and sign-up require SMTP on the backend.

```sh
test -f LightStudioRN/.env.local || cp LightStudioRN/.env.example LightStudioRN/.env.local
```

In `LightStudioRN/.env.local`, set `EXPO_PUBLIC_API_URL` to an API origin the iPhone can reach. Omit the `/v1` suffix. The example points to the team's HTTPS API. Its `/health` endpoint should return `"status":"ok"`. For an API on your development Mac, use the Mac's LAN address. If using HTTP on the LAN, set `LIGHTSTUDIO_ALLOW_LOCAL_HTTP=1`, then regenerate and rebuild the iOS app. See the [server README](../server/README.md) for backend startup and email configuration.

If signing with a Personal Team, replace the example below with your own bundle ID. Use it consistently when generating the project, starting Metro, and building the app. The bundle ID setting configures signing. The app still uses email sign-in.

```sh
export LIGHTSTUDIO_LOCAL_BUNDLE_ID=com.yourname.lightstudio.local
pnpm prebuild
(cd LightStudioRN/ios && BUNDLE_GEMFILE=../../Gemfile rbenv exec bundle exec pod install)
open LightStudioRN/ios/app.xcworkspace
```

In Xcode, select the `app` scheme and your iPhone. Choose your development team under **Signing & Capabilities**. Prebuild generates the product's iOS project. The root `pnpm pods` command installs Pods for the technical demo. The product deployment target is **iOS 18.0**. When installing an existing build, use the `MinimumOSVersion` in its `Info.plist` to check device compatibility.

## 3. Choose a Debug or Release build

- **Debug with Metro.** Run `pnpm start` from the repository root, then run the Debug configuration from the product workspace in Xcode. You can also set the same bundle ID in a second terminal and run `npm --prefix LightStudioRN run ios -- --device`. If the app shows **Searching for development servers**, check that the iPhone can reach the product's Metro server. Expo Go lacks the native relighting module.
- **Release for device testing without Metro.** Install Pods and configure signing as above before building. If Xcode reports a missing provisioning profile, confirm your development team and device setup in Xcode first.

```sh
xcodebuild \
  -workspace LightStudioRN/ios/app.xcworkspace \
  -scheme app -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath artifacts/ProductRelease \
  DEVELOPMENT_TEAM=YOUR_TEAM_ID CODE_SIGN_STYLE=Automatic \
  build

xcrun devicectl list devices
xcrun devicectl device install app --device YOUR_DEVICE_ID \
  artifacts/ProductRelease/Build/Products/Release-iphoneos/app.app
```

Replace the team and device IDs, and keep the iPhone unlocked during installation. Release embeds the JS bundle. First sign-in still requires a network connection. After changing `.env.local`, restart Metro for Debug or rebuild for Release. Changes to Swift, Metal, models, or native dependencies also require a rebuild.

## 4. Verify on an iPhone

1. **Home.** Choose a language and sign in with the test email account. Tap **Start lighting** to choose a photo or open the live camera.
2. **Photo.** Select and confirm a photo, add a light, adjust ambient brightness, and switch between the original and relit views. Save the project, reopen it from the project list, then use **Next** to export a JPG or PNG. Check that the export retains the lighting and hides editing markers.
3. **Live camera.** Grant camera access and wait for normal tracking. Tap the preview to place a light, drag with one finger to move it, and pinch with two fingers to adjust its distance. Saving an AR project requires a map in the extending or mapped state. Reopen it in the original room to relocalize. You can also capture a relit JPG or record a silent MP4 from the preview.
4. **Subject lighting templates and sync.** Save a subject lighting template from Light Management and apply it in a photo or AR scene. To sync an account project, go online and select it for upload. On `main`, native AR map restoration is limited to the device that saved the map.

If the app reports an incompatible local database, use a separate test bundle ID to preserve the existing app data. With the same bundle ID, choosing **Reset local data** clears the local database. Unsynced projects cannot be recovered from the cloud.

## Automated checks

```sh
pnpm check:integration
node --test LightStudioRN/tests/*.test.mjs
pnpm app:export
```

`app:export` produces an iOS JS/Hermes bundle. Use the simulator to check navigation, UI, and supported photo workflows. Use an iPhone to test AR tracking, map restoration, and live recording.

See the [main app handoff](../docs/handoff/main-app-development.md) for model sources and integration details. The [repository README](../README.md) covers the technical demo and model comparisons.
