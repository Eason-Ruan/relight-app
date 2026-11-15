# Provenance and licenses

Selected Swift algorithms, tests and DA3 conversion/validation tools derive from
[Eason-Ruan/TypeGPU-relighting](https://github.com/Eason-Ruan/TypeGPU-relighting),
baseline commit `e8ccdaa7`. This repository starts a new Git history. The source
repository's MIT license is preserved in [LICENSE](LICENSE).

The optional TypeGPU lighting look adapts the screen-space lighting algorithms
from the same revision's [monocular light injection example](https://github.com/Eason-Ruan/TypeGPU-relighting/blob/e8ccdaa7/apps/typegpu-docs/src/examples/image-processing/monocular-light-injection/shaders.ts)
to the native Metal renderer.

The technical demo uses the TypeGPU inference implementation from the same
example and revision with the converted DepthART relative-depth Small and Base
weights. The [asset manifest](assets/depthart/manifest.json) pins the upstream
bundles. Their [license](assets/depthart/LICENSE) and [conversion notice](assets/depthart/NOTICE)
ship alongside the weights.

The default Depth Anything V2 Small model uses Apple's published Float16 Core ML
package. The [model manifest](modules/spatial-relight/ios/Resources/Models/DepthAnythingV2SmallF16.manifest.json)
records the source revision and verified file hashes. The app bundles the
[attribution and Apache-2.0 license](modules/spatial-relight/ios/Resources/Models/LICENSE-DA-V2.txt).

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
