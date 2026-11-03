# Provenance and licenses

Selected Swift algorithms, tests and DA3 conversion/validation tools derive from
[Eason-Ruan/TypeGPU-relighting](https://github.com/Eason-Ruan/TypeGPU-relighting),
baseline commit `e8ccdaa7`. This repository starts a new Git history. The source
repository's MIT license is preserved in [LICENSE](LICENSE).

The DA3 Small model is derived from the upstream Depth Anything 3 project and
its pinned checkpoint identified in
[DA3Small.manifest.json](modules/spatial-relight/ios/Resources/Models/DA3Small.manifest.json).
The Apache-2.0 model license is preserved in
[LICENSE-DA3.txt](modules/spatial-relight/ios/Resources/Models/LICENSE-DA3.txt).
Weights are distributed separately in this repository's private model Release;
their archive and individual file hashes are verified before building.

Expo, React, React Native and other package dependencies retain their own
licenses in their distributions. Dependency versions are recorded in the pnpm,
Bundler and CocoaPods lockfiles. No source monorepo or previous app sandbox is
required by the new application's build or runtime.
