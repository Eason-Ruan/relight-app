# Relight

`LightStudioRN/` contains the product app. `src/` provides business services, `modules/spatial-relight/` provides native relighting, and `server/` provides the account and cloud sync API. A single checkout is enough to build the app.

## Build and test the product app

Start with the **[product README](LightStudioRN/README.md)**. It covers Xcode and the Metal Toolchain, locked dependencies, the Apple V2 model, API configuration, iOS project generation, and Pods. First launch requires email sign-in. You can use a team test account.

| | Product app | Technical demo |
| --- | --- | --- |
| Xcode workspace and scheme | `LightStudioRN/ios/app.xcworkspace`, scheme `app` | `ios/Relight.xcworkspace`, scheme `Relight` |
| Generate the project | Run `pnpm prebuild` after the first checkout | Run `pnpm demo:prebuild` when regenerating the demo |
| Install Pods | Follow the product README in `LightStudioRN/ios` | Run `pnpm pods` from the repository root |
| Download models | `npm --prefix LightStudioRN run models:fetch` downloads Apple V2 Small | `pnpm models:fetch` downloads V2, DA3, and DepthART. DA3 requires access to a private Release |
| Minimum iOS deployment target | 18.0 | 26.0 |

For Debug, run `pnpm start` to launch the product's Metro server. For testing without Metro, use the product README to build and install a signed Release. The photo and live relighting workflows require a build with the native module. Test AR tracking and map recovery on an iPhone.

```sh
pnpm check:integration  # Business, server, and product type checks and regressions
pnpm app:export         # Export the product's iOS JS/Hermes bundle only
```

See the [main app handoff](docs/handoff/main-app-development.md) for model details, signing, and integration history. The [server README](server/README.md) covers self-hosting and email sign-in.

---

The sections below cover the **technical demo and historical milestones**. Use the [product README](LightStudioRN/README.md) for the current build, sign-in, and device testing instructions.

## Backend milestone on November 10, 2026

The `codex/backend-development` branch delivered mobile data services, the cloud API, deployment configuration, and documentation. The product frontend was integrated later. The [backend handoff](docs/handoff/2026-11-10-backend-submission.md) records 191 tests, ECS deployment status, and the remaining Apple, native, and frontend checks.

At that milestone, the mobile SQLite schema was v4 and the cloud schema was v2. The cloud service was deployed, with Sign in with Apple pending on real devices. The milestone sections below preserve the development history.

The technical demo is an Expo and React Native spatial relighting app for iPhone on iOS 26 or later. React Native manages the UI and MVVM state. The local `SpatialRelight` Expo module handles ARKit, Core ML inference with Apple DA V2 Small or DA3-Small, and live Metal rendering.

The requirements were based on **revision 435** of the [System Architecture and Development Schedule](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f). The native implementation was ported from [Eason-Ruan/TypeGPU-relighting at e8ccdaa7](https://github.com/Eason-Ruan/TypeGPU-relighting/tree/e8ccdaa7). This repository builds independently of that checkout.

## Early technical demo features

- Live AR camera preview in 3:4 portrait or 4:3 landscape. Tap a target to place a point light, or choose an area light or spotlight from the bottom lighting controls before placing it. Up to eight lights can be enabled at once.
- The early demo defaults to Apple DA V2 Small at 518×392. Switch to DA3-Small at 336×252 in the same scene. The selected AR plane is used to reconstruct a metric surface. Compare camera, relit, depth, and normal views.
- Adjust the selected light's height, intensity, RGB color, or color temperature. Area lights have width, height, orientation, rotation, and softness controls. Spotlights have beam angle, orientation, and edge softness controls.
- Creating a project from an image opens the native photo preview. Light positions use UV coordinates relative to the oriented image. Area light dimensions are measured relative to the image's short edge.
- Create a demo scene, save its local AR map, lights, and reference image, or restore the latest archive. Restoration relocalizes in the original scene and prepares depth automatically.
- The demo shows tracking, model, geometry, asynchronous errors, and unsupported-device states. It pauses in the background, resumes in the foreground, and frees resources when closed.

At this stage, local SQLite supported projects, revision history, assets, and map indexing. The home screen supported creation, renaming, deletion, historical revisions, and persistent photo imports. Project saves committed a native capture in a database transaction. The standalone AR demo wrote a native archive. Personal template storage, conversion interfaces, accounts, community features, and cloud sync were wired in. Real spatial conversion, on-device Apple sign-in, and native cross-device map import were still pending.

The demo's comparison screen reports rendered frame rate, GPU time, inference time, and valid coverage. Photo and AR share Metal lighting functions. Measure frame rate with eight lights enabled on a physical device.

## Technical demo development environment

| Tool | Pinned version or requirement |
| --- | --- |
| Node.js | 26.11.1 in `.node-version` |
| pnpm | 11.25.0 in `package.json#packageManager` |
| Expo / React Native / React | 58.0.22 / 0.88.1 / 19.3.0 |
| Ruby | 3.4.11 via rbenv, as specified in `.ruby-version` |
| Bundler | 2.6.9 in `Gemfile.lock` |
| CocoaPods / xcodeproj | 1.17.0 / 1.28.1, managed by Bundler |
| Apple toolchain | macOS, Xcode with the iOS 26 SDK, selected Xcode Command Line Tools, and the Metal Toolchain |
| Model downloads | Python 3, curl, and GitHub CLI with access to the repository's private Release |

Install the Metal Toolchain when setting up Xcode. The native module builds its `.metal` shaders during the Pods build.

```sh
xcodebuild -downloadComponent MetalToolchain
```

From the repository root, install dependencies, fetch the pinned models, and install Pods.

```sh
pnpm install --frozen-lockfile
gh auth status
pnpm models:fetch
rbenv exec gem install bundler -v 2.6.9
rbenv exec bundle install
pnpm pods
```

`pnpm pods` runs `rbenv exec bundle exec ruby tools/install_pods.rb`. By default, `ios/Podfile` downloads pinned React Native and Hermes binaries from Google's Maven Central mirror. Their contents match the upstream release hashes. The mirror URL affects the Podspec checksum, so the lockfile and mirror are pinned together. CI and local development use `tools/install_pods.rb` to verify the dependency graph. After changing `ENTERPRISE_REPOSITORY`, reinstall Pods and review the lockfile. The pinned default mirror requires no environment override. The existing lockfile includes the storage and identity Pods.

Expo 58's prebuilt `ExpoModulesCore` Podspec includes the absolute checkout path in two places. A different checkout path changes its standard Podspec checksum. The installer permits that checksum to vary and verifies the full JSON SHA-256 after normalizing the checkout path. Other dependency versions, sources, and checksums must match the lockfile. It also checks that the generated lockfile and `Pods/Manifest.lock` match and keeps the checksums from the installed Pods.

Apple publishes DA V2 Small as an FP16 Core ML package on Hugging Face. The DA3 source is the `models-da3-small-v1` Release in `Eason-Ruan/relight-app`, asset `DA3Small-336x252.mlpackage.zip`. `tools/model-release.json` pins the ZIP hash, and the model manifest pins the files inside the package. Git excludes model weights. The downloader verifies an existing package and reports a mismatch while preserving the files for inspection. [Model download details](modules/spatial-relight/ios/Resources/Models/MODEL.md)

## Run and build the technical demo

Use a native development build with the `SpatialRelight` module.

```sh
pnpm demo:start
```

In a second terminal, run `pnpm demo:ios` to build and open the demo. In Xcode, you can open `ios/Relight.xcworkspace` and select the `Relight` scheme and target device. Building for a physical iPhone requires Apple development signing.

To compare relighting on an iPhone, run the `Relight` scheme and open the demo. Aim at a tabletop or the floor at an angle so points in the same calibration region have different depths. Tap a target to place a light. In the relit view, switch from DA V2 to DA3 and back. Wait for depth to be ready after each switch, then compare the same object edge. Your model choice applies to the current session. [Device depth sources and automatic plane selection](docs/automatic-ar-depth.md)

The root demo defaults to local mode. You can sign it with a Personal Team under **Signing & Capabilities**. To try Sign in with Apple in the demo, set `EXPO_PUBLIC_API_URL`, regenerate the demo project as shown below, and choose a team with Sign in with Apple support. The `LightStudioRN` product app uses email sign-in.

The repository includes the demo iOS project and native test hosts. After regenerating the project because of changes to `app.config.ts` or a native plugin, restore the test targets and schemes, install Pods, and review the native diff.

```sh
pnpm demo:prebuild
rbenv exec bundle exec ruby tools/configure_test_host.rb
pnpm pods
```

`configure_test_host.rb` configures the `RelightTests` host tests and `RelightUITests` UI tests. Run them from the shared `Relight` and `RelightUI` schemes, respectively. The test sources live under `ios/`. The demo targets iPhone on iOS 26.0 or later and supports portrait and both landscape orientations.

## Verification and device testing

Use the commands below for automated and simulator checks. See the [verification log](docs/verification.md) for completed and pending checks. Build commands, acceptance checklists, and historical model reports document different parts of verification.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:swift
python3 -m unittest discover -s tools -p 'test_*.py'
pnpm exec expo export --platform ios --output-dir artifacts/js-export
xcodebuild -workspace ios/Relight.xcworkspace -scheme Relight \
  -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath artifacts/DerivedData build CODE_SIGNING_ALLOWED=NO
```

Use the simulator to check compilation, native module and view mounting, resources and model state, editor navigation, orientation, and the unsupported-AR message. The editor mounts the native view with a session in the `created` state. Camera-based AR tracking, live relighting, and map restoration require a physical device.

For the demo, use an ARKit-capable iPhone on iOS 26 or later. Grant camera permission, slowly pan around the scene, and tap to place lights. Check taps in portrait and landscape, all four preview modes, light height, intensity, RGB color, and final slider values. Save, close, and reopen the scene to check the reference image, relocalization, and automatic depth recovery. Check pause, resume, and resource cleanup. Camera denial, tracking loss, and an unavailable model should show the corresponding error. Measure performance, ANE allocation, and sustained thermal behavior on the device.

[Architecture and bridge contracts](docs/architecture.md) · [Migration notes and source mapping](docs/migration.md)

## Milestone I — Business data services

This milestone added business contracts, workspaces, validation and error handling, history queries, restoration preparation, and standalone in-memory examples. Run `pnpm example:business` for normal saves, stale-head conflicts, missing template references, and synthetic native snapshots. Run `pnpm test:business-schema` to check the database design. These examples run without model downloads or an iOS app.

These examples run outside the app and use in-memory data and synthetic captures. They exercise neither SQLite nor access to real assets, spatial conversion, or the cloud service. [Milestone I handoff](docs/business/milestone-i.md) · [Local database design](docs/database/README.md)

## Milestone II — Local persistence

The second milestone added SQLite migrations, projects and revision history, persistent assets and map references, transactional saves, conflict checks, deletion notifications, and a local outbox. Run `pnpm example:local` to verify an on-disk save and reopen. This milestone supported importing and viewing photos before the native relighting integration. On Mac, its first build after adding Expo native dependencies used `pnpm pods:storage`. [Milestone II handoff](docs/business/milestone-ii.md)

## Milestone III — Personal templates and conversion interfaces

This milestone added the SQLite template library, immutable imported and appended versions, renaming and soft deletion, editor application, native confirmation, and project provenance. Run `pnpm example:presets` to exercise the on-disk workflow with test doubles for spatial conversion and native capture.

At this milestone, a real converter could be injected before local service initialization. The app requested missing references and displayed a clear error if no converter was configured. On-device reference capture and cross-scene acceptance were still pending. [Milestone III handoff](docs/business/milestone-iii.md) · [Template JSON sample](docs/business/examples/preset-v1.json)

## Milestone IV — Accounts, sync, and community templates

This milestone delivered the local Node HTTP API, server SQLite and persistent files, Apple sign-in verification and credential storage, account workspaces, a frozen outbox, asset-first uploads, idempotent retries, per-operation receipts, revision conflict merging, and community template search, import, and publication.

On the course Windows computer, `Development/Start-Cloud-Server.cmd` built and started the API with data in `Development/data/cloud-server`. Relevant commands were `pnpm server:build`, `pnpm server:smoke`, and `pnpm test:cloud`. The app at that milestone used local mode without `EXPO_PUBLIC_API_URL`. Cloud deployment, production Apple credentials, and cross-device AR restoration were still pending.

For the native demo, the Mac setup used `pnpm pods:cloud` before rebuilding and testing Apple sign-in and SecureStore. [Milestone IV handoff](docs/business/milestone-iv.md) · [Server README](server/README.md) · [HTTP API](docs/api/cloud-v1.md)

## Milestone V — Handoff, operations, and verification

Run `pnpm check:handoff` for type checks, architecture checks, server compilation, JS and TS tests, database design checks, and compiled-process smoke tests. The checker also accepts `--ios-export`. Reports live under `artifacts/verification/<run-id>/` and record failures by step.

Use `pnpm example:api` to replay the documented requests and `pnpm test:maintenance` to test backup and restore. After building, use `pnpm server:maintenance --help` for offline data operations. Stop writers before maintenance. Commands acquire an exclusive lock and verify the database and objects. Restore uses a new directory.

The Windows verification covers that environment. Apple sign-in, native macOS builds, iPhone behavior, and production deployment need their own checks.

[Milestone V handoff](docs/business/milestone-v.md) · [Integration entry points](docs/handoff/README.md) · [Acceptance matrix](docs/handoff/acceptance.md) · [Database maintenance](docs/ops/database-maintenance.md)

## Historical frontend integration on November 7, 2026

At that milestone, the frontend remained in a separate LightStudioRN checkout. This repository retained its demo entry files, dependencies, and native algorithm. A provisional in-repository frontend copy had been removed. The mobile service entry points `src/integration/mobile.ts` and `ProjectBridge.ts` were introduced. The frontend imported these services locally and loaded the native module through Expo Autolinking.

That milestone focused on local source integration. The server, ECS configuration, cloud code, and packaging were outside its scope. The current single-checkout instructions are in the [product README](LightStudioRN/README.md).
