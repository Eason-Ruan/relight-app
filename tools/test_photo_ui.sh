#!/usr/bin/env bash
# Usage: bash tools/test_photo_ui.sh SIMULATOR_UDID LOCAL_IMAGE [DERIVED_DATA]
# The simulator must already be booted. Imports through the real Files picker.
set -euo pipefail
photo_ui_simulator="${1:?Provide a booted simulator UDID}"
photo_ui_image="${2:?Provide a local photo fixture}"
photo_ui_derived="${3:-/private/tmp/relight-photo-ui-derived}"
photo_ui_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
photo_ui_output="$(mktemp -d /private/tmp/relight-photo-ui-results.XXXXXX)"
python3 "$photo_ui_repo/tools/prepare_photo_ui_fixture.py" --simulator "$photo_ui_simulator" --image "$photo_ui_image"
TEST_RUNNER_RELIGHT_PHOTO_UI_FIXTURE=1 xcodebuild \
  -workspace "$photo_ui_repo/ios/Relight.xcworkspace" -scheme RelightUI -configuration Release \
  -destination "platform=iOS Simulator,id=$photo_ui_simulator" -derivedDataPath "$photo_ui_derived" \
  -resultBundlePath "$photo_ui_output/PhotoUIResults.xcresult" -parallel-testing-enabled NO \
  -only-testing:RelightUITests/EditorLifecycleUITests/testPhotoProjectImportMultiLightSaveAndReopen \
  CODE_SIGNING_ALLOWED=NO ENABLE_TESTABILITY=YES ONLY_ACTIVE_ARCH=YES test
