Pod::Spec.new do |s|
  s.name = 'SpatialRelight'
  s.version = '0.1.0'
  s.summary = 'Native spatial relighting runtime for the Relight iOS app'
  s.description = 'ARKit, Core ML and Metal behind an Expo Modules adapter.'
  s.author = 'Eason-Ruan'
  s.homepage = 'https://github.com/Eason-Ruan/relight-app'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/Eason-Ruan/relight-app.git', :tag => s.version.to_s }
  s.platform = :ios, '18.0'
  s.swift_version = '5.0'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'ARKit', 'AVFoundation', 'CoreML', 'Metal', 'MetalKit', 'CoreVideo', 'CoreImage', 'UIKit', 'QuartzCore'
  s.source_files = '**/*.{h,m,mm,swift}'
  s.resource_bundles = {
    'SpatialRelightResources' => [
      'Resources/Models/DepthAnythingV2SmallF16.mlpackage',
      'Resources/Models/DepthAnythingV2SmallF16.manifest.json',
      'Resources/Models/LICENSE-DA-V2.txt'
    ] + (ENV['SPATIAL_RELIGHT_PRODUCT_MODELS'] == '1' ? [] : [
      'Resources/Models/DA3Small.mlpackage',
      'Resources/Models/DA3Small.manifest.json',
      'Resources/Models/LICENSE-DA3.txt'
    ])
  }
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'ENABLE_USER_SCRIPT_SANDBOXING' => 'NO'
  }
  s.script_phase = {
    :name => 'Compile Relight Metal library',
    :execution_position => :before_compile,
    :input_files => ['${PODS_TARGET_SRCROOT}/Rendering/RelightShaders.metal'],
    :output_files => ['${PODS_CONFIGURATION_BUILD_DIR}/SpatialRelight/SpatialRelightResources.bundle/RelightShaders.metallib'],
    :script => <<-'SCRIPT'
set -eu
bundle_dir="${PODS_CONFIGURATION_BUILD_DIR}/SpatialRelight/SpatialRelightResources.bundle"
mkdir -p "$bundle_dir" "$DERIVED_FILE_DIR"
case "$PLATFORM_NAME" in
  iphonesimulator) deployment_flag="-mios-simulator-version-min=18.0" ;;
  iphoneos) deployment_flag="-mios-version-min=18.0" ;;
  *) echo "Unsupported Relight Metal platform: $PLATFORM_NAME" >&2; exit 1 ;;
esac
# Xcode ships Metal as a separately installed toolchain. Selecting its stable name
# avoids xcrun resolving the unavailable system-toolchain proxy after installation.
xcrun --toolchain Metal --sdk "$PLATFORM_NAME" metal -c "$PODS_TARGET_SRCROOT/Rendering/RelightShaders.metal" -o "$DERIVED_FILE_DIR/RelightShaders.air" "$deployment_flag"
xcrun --toolchain Metal --sdk "$PLATFORM_NAME" metallib "$DERIVED_FILE_DIR/RelightShaders.air" -o "$bundle_dir/RelightShaders.metallib"
SCRIPT
  }
end
