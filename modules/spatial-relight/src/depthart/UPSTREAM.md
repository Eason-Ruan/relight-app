The `inference/` directory is adapted from Software Mansion TypeGPU's
`apps/typegpu-docs/src/examples/image-processing/monocular-light-injection/inference`,
source revision `e8ccdaa75f943ef97145506e6b831ffca6dfcd62`.

Runtime pins: TypeGPU 0.12.6, unplugin-typegpu 0.12.4,
react-native-webgpu 0.21.2 (Dawn/Metal).

Small/Base balanced bundles are pinned to Hugging Face revision
`913a7c13ddfbd48549279555d1db98172e8e5e0d` from reczkok/depthart-typegpu,
matching the upstream model-store.ts. The application loads only bundled files.

Adaptations: native same-frame pixel-center full-sensor letterbox mapping replaces
the browser demo's centered square crop; the native output retains the original
signed relative disparity. The browser visualization's percentile normalization,
temporal smoothing and synthetic lighting depth never enter native calibration.

The copied kernel files retain upstream operator syntax and are compiled with
unplugin-typegpu/babel. `@ts-nocheck` on vendored files permits upstream vector
operators without installing a custom TypeScript compiler. The mobile-specific
preprocessor and runner are type checked normally. See LICENSE-TypeGPU.txt.

The demo-only runtimeCompatibility.ts fills missing Hermes DataView float16
read/write methods with direct binary64-to-binary16 ties-to-even conversion.
TextDecoder/TextEncoder are provided by the pinned Hermes runtime. No global
compatibility code is imported into the product entry.
