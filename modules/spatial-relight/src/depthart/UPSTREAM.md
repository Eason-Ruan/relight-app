The `inference/` directory is adapted from Software Mansion TypeGPU's
`apps/typegpu-docs/src/examples/image-processing/monocular-light-injection/inference`,
source revision `e8ccdaa75f943ef97145506e6b831ffca6dfcd62`.

Runtime pins: TypeGPU 0.12.6, unplugin-typegpu 0.12.4,
react-native-webgpu 0.21.2 (Dawn/Metal).

Small/Base/Large balanced bundles are pinned to Hugging Face revision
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


`reconstructShaders.ts` and `reconstructRange.ts` adapt the same upstream
monocular-light-injection surface, histogram and relighting algorithms. They add
finite/content-rectangle masking, full-aspect display transforms, eight projected
lights, all nine samples for area lights, spot cones and optional light bulbs.
The pure path keeps the disparity, history and surface on the inference device.
The legacy calibration path above retains its signed raw output and readback.

The reconstruction GPU runtime uses Worklets 0.13 bundle mode. Only the technical
Demo's Babel/Metro configuration enables it. `reconstructRunner.ts` waits for a
native frame lease, dispatches GPU work on a dedicated runtime, acknowledges the
lease and consumes an explicit detach barrier before drawable ownership changes.
Switching between the two DepthART backends reuses the selected model's
inference plan and GPU weights. Switching to Core ML or closing the session
uses an explicit retirement receipt after destroying the GPU model resources.
While a model loads, native camera preroll remains the sole presenter; Dawn
acquires the layer only after native rendering has drained.
`withDemoWorkletMetro.cjs` applies the documented generated-module SHA workaround
in memory, without modifying installed packages. See:
https://docs.swmansion.com/react-native-worklets/docs/bundleMode/setup/

Validation: `node tools/validation/reconstruct-webgpu.mjs` serves independent
WebGPU checks for compiled shader validation, masked histogram/history,
zero-light passthrough, eight mixed lights and the bulb toggle. Browser pixels
are read back only in that separate validation harness; the native reconstruction
runner never maps a pixel buffer or transfers a pixel payload.

The runner explicitly installs the native SDK before capturing `RNWebGPU` for
its worklet initializer. Metro inline-requires can otherwise defer a named
SDK import until after that first global read; a real Simulator/Hermes replay
exposed and verified the installation-order regression.
