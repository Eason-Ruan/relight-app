# Main App Setup, Models, and iPhone Debugging

Follow the [product README](../../LightStudioRN/README.md) for a first build and device testing. This page records the integration history and native build details. Run the commands from the repository root unless specified otherwise.

## Changes since Yankai's original frontend

The comparison uses Yankai's frontend at `2fb5cfc` and `413176c` and the integration at `2457a57`. Earlier documentation covered an Expo Go UI demo and a two-checkout setup.

| Area | Earlier workflow | Current `main` |
| --- | --- | --- |
| Source layout | Separate frontend and business-service checkouts | `LightStudioRN`, business services, and native modules share one checkout |
| Linking | `link-relight.cjs`, `relight.config.json`, and a machine-specific `backendPath` | Metro, TypeScript, and Autolinking resolve modules in this repository |
| Root commands | Started the technical demo | `pnpm start` and `pnpm ios` launch the product |
| Native projects | Generated from the frontend with external modules | The product generates `LightStudioRN/ios`. The root `ios` directory belongs to the technical demo |
| Relighting | The initial UI and integration had native work pending | Photos and live AR share Apple V2 Small F16 and Metal |
| Product model download | Ran the full model downloader in the source checkout | The product `models:fetch` command downloads V2 |
| Runtime | Expo Go previewed the UI | The product requires a native build that includes `SpatialRelight` |
| Editor entry points | The import screen included video | The home screen offers photo and live relighting. Live mode can capture photos and video |

## Prepare your Mac

The repository pins Node 26.11.1, pnpm 11.25.0, Ruby 3.4.11, Bundler 2.6.9, and CocoaPods 1.17.0. Use the full Xcode installation and select its Command Line Tools. Check that the Metal compiler can run before building. The generated product project targets iOS 18.0. For existing builds, check the bundle's `MinimumOSVersion`.

```sh
node --version
pnpm --version
rbenv version
xcodebuild -version
xcrun --toolchain Metal --sdk iphoneos metal --version
# If the toolchain is missing, run this once:
# xcodebuild -downloadComponent MetalToolchain

pnpm install --frozen-lockfile
pnpm app:install
rbenv exec gem install bundler -v 2.6.9
rbenv exec bundle install
npm --prefix LightStudioRN run models:fetch
```

The root project uses `pnpm-lock.yaml`. `pnpm app:install` runs `npm ci` in the product project using its own `package-lock.json`.

## Download the product model

```sh
npm --prefix LightStudioRN run models:fetch
# Equivalent command from the repository root
python3 tools/fetch_model.py --model daV2Small
```

The script downloads Apple's official `DepthAnythingV2SmallF16.mlpackage` from the public Hugging Face repository `apple/coreml-depth-anything-v2-small` at revision `cfef6f6f2a70783dedc0bfae40cecbc2052285d3`. The input and output dimensions are 518×392. The script uses curl to download the files listed in the manifest and checks each SHA-256 hash. The build uses Apple's package directly without local conversion or quantization.

The package and manifest are stored here.

```text
modules/spatial-relight/ios/Resources/Models/
  DepthAnythingV2SmallF16.mlpackage/
  DepthAnythingV2SmallF16.manifest.json
```

Git excludes model weights. Fetch them after a clean checkout or on a new machine. The downloader verifies an existing package. If it reports a mismatch, move the existing package aside and rerun it. The native build embeds the downloaded model in the installation bundle.

The product config plugin adds `SPATIAL_RELIGHT_PRODUCT_MODELS=1` to the generated Podfile. The SpatialRelight Pod then bundles V2 only. Product photo and live sessions use `coremlMetal + daV2Small + matched` and run independently of the demo's WebGPU runtime.

To prepare the technical demo as well, run the following.

```sh
gh auth status
pnpm models:fetch
```

The root command fetches V2, DA3, and DepthART Small, Base, and Large at 448×448 in the balanced variant. DA3 comes from the private GitHub Release `models-da3-small-v1`, so authenticate `gh` with repository access. DepthART comes from a pinned public Hugging Face revision and is stored in `assets/depthart/`. The script verifies each model against its manifest. For product testing, the V2 command is sufficient.

## Generate and sign the product iOS project

Git ignores `LightStudioRN/ios`. Generate it after the first checkout. For Personal Team testing, set a unique bundle ID and use the same value for prebuild, Metro, and the Expo build.

```sh
export LIGHTSTUDIO_LOCAL_BUNDLE_ID=com.yourname.lightstudio.local
pnpm prebuild

(cd LightStudioRN/ios && BUNDLE_GEMFILE=../../Gemfile rbenv exec bundle exec pod install)
```

`LIGHTSTUDIO_LOCAL_BUNDLE_ID` overrides the default `com.zhangyankai.lightstudio.rn` and removes the Sign in with Apple entitlement for Personal Team signing. A team authorized to use the default bundle ID can keep it. The product uses email sign-in.

In Xcode, open `LightStudioRN/ios/app.xcworkspace` and select the `app` scheme and your iPhone. Choose your development team under **Signing & Capabilities**. Use the bundle ID and team assigned to your developer account.

The root `pnpm pods` command runs the technical demo's controlled Pods installer. Use the `LightStudioRN/ios` command above for the product. After changing native generation settings, rerun product prebuild and Pod installation and review the generated changes.

## Develop and debug

In the first terminal, use the same `LIGHTSTUDIO_LOCAL_BUNDLE_ID` as during project generation and start Metro.

```sh
pnpm start
```

In a second terminal, use the same signing configuration from the repository root.

```sh
export LIGHTSTUDIO_LOCAL_BUNDLE_ID=com.yourname.lightstudio.local
npm --prefix LightStudioRN run ios -- --device
```

`pnpm start` runs `npm --prefix LightStudioRN run start -- --dev-client`. `pnpm ios` runs the product's `expo run:ios`. You can also use **Run** in the product workspace. A development build uses Metro. If the app shows **Searching for development servers**, start the product's Metro server, check that the iPhone can reach it, and select the server.

Metro usually refreshes React and TypeScript changes. Rebuild and reinstall after changing Swift, Metal, native dependencies, or the bundled model. Changes to native generation settings also require prebuild and Pod installation.

Test AR tracking, light placement, and map restoration on an iPhone. The simulator is useful for layout, navigation, error states, and supported photo workflows.

## Install a Release build that runs without Metro

After downloading the model, generating the project, installing Pods, and configuring signing, build from the repository root.

```sh
xcodebuild \
  -workspace LightStudioRN/ios/app.xcworkspace \
  -scheme app -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath artifacts/ProductRelease \
  DEVELOPMENT_TEAM=YOUR_TEAM_ID CODE_SIGN_STYLE=Automatic \
  build
```

Replace `YOUR_TEAM_ID` with your development team ID and use the bundle ID set during project generation. Command-line signing uses your Xcode account, certificate, and provisioning profile.

The build produces `artifacts/ProductRelease/Build/Products/Release-iphoneos/app.app`. Release embeds the JS bundle and runs without Metro. Install through Xcode or use the following commands.

```sh
xcrun devicectl list devices
xcrun devicectl device install app --device YOUR_DEVICE_ID \
  artifacts/ProductRelease/Build/Products/Release-iphoneos/app.app
xcrun devicectl device process launch --device YOUR_DEVICE_ID \
  com.yourname.lightstudio.local
```

Unlock the iPhone and trust the developer. Use the generated project's bundle ID to launch the app. `pnpm app:export` produces a JS/Hermes bundle. An iPhone installation package also requires a native build and signing.

## Verify the product on an iPhone

On first launch, choose a language and sign in with the team's test email account. Tap **Start lighting** to choose a photo or open the live camera.

When AR tracking is ready, tap the preview to place a light 1 meter in front of the camera. Drag with one finger to move it and pinch with two fingers to adjust its distance. Try fullscreen, lamp visibility, ambient brightness, and all three light types. Saving requires normal tracking and an ARKit map in the extending or mapped state. The save panel explains why the map may be unavailable. Return to the original scene to relocalize when reopening an AR project.

Photo mode uses V2 depth and Metal relighting. It supports lamp bodies, outlines, hidden lamp positions, ambient brightness, light groups, and JPG or PNG export. Exports exclude lamp bodies and editing markers. Subject cylinder templates work in photo and live AR. On `main`, native AR map restoration is limited to the device that saved the map.

## Cloud configuration and the technical demo

First sign-in and cloud sync require a reachable API. Copy `LightStudioRN/.env.example` to `LightStudioRN/.env.local` and confirm that `EXPO_PUBLIC_API_URL` points to an API origin the iPhone can reach. After sign-in, existing projects can be edited, saved, and reopened offline.

Use `pnpm demo:start`, `pnpm demo:ios`, and `pnpm demo:prebuild` for the technical demo. Its Xcode workspace is `ios/Relight.xcworkspace`, with the `Relight` scheme. The demo retains three pipelines, multiple models, and legacy entry points for algorithm comparisons.

## Checks before submitting changes

```sh
pnpm typecheck
pnpm lint
pnpm app:check
npm --prefix LightStudioRN run test:entry
npm --prefix LightStudioRN run test:photo
```

`pnpm check:integration` runs broader business, cloud, and product checks. Use these checks alongside a native build and iPhone testing.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The technical demo opens instead of the product | Open the product's `LightStudioRN/ios/app.xcworkspace` and select the `app` scheme |
| **Searching for development servers** | For Debug, start the product's Metro server with `pnpm start` and check connectivity. Use a signed Release to test without Metro |
| `SpatialRelight` is missing | Use a native build. Generate the product project, install Pods, and rebuild |
| The product build asks for DA3 | Check that the plugin generated `SPATIAL_RELIGHT_PRODUCT_MODELS=1` in the product Podfile, then reinstall the product Pods |
| The V2 model is missing | Run the product's `models:fetch` and rebuild. `app:check` checks that the model directory exists. The downloader verifies the file hashes |
| Personal Team reports an unsupported Apple sign-in entitlement | Set your own `LIGHTSTUDIO_LOCAL_BUNDLE_ID`, regenerate the product project, and check signing |
| The live save button is disabled | Check the save panel for tracking, map readiness, or relocalization status. The map may still be preparing while relighting is visible |
| Swift or Metal changes do not appear after refresh | Rebuild and reinstall the native app, then confirm its bundle ID |
