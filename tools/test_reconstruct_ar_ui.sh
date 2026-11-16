#!/usr/bin/env bash
# Real AR only. Run after the formal device benchmark has finished.
# Usage: bash tools/test_reconstruct_ar_ui.sh [--dry-run] DEVICE_UDID TEAM [DERIVED_DATA] [RESULTS_DIR]
set -euo pipefail
reconstruct_ui_dry=0
if [[ "${1:-}" == "--dry-run" ]]; then reconstruct_ui_dry=1; shift; fi
reconstruct_ui_device="${1:?Provide a physical iPhone UDID}"
reconstruct_ui_team="${2:?Provide the development team for app and UI-runner signing}"
reconstruct_ui_derived="${3:-/private/tmp/relight-real-ar-ui-derived}"
reconstruct_ui_results="${4:-/private/tmp/relight-real-ar-ui-$(date +%Y%m%d-%H%M%S)}"
reconstruct_ui_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
reconstruct_ui_command=(env TEST_RUNNER_RELIGHT_REAL_AR_UI=1
  "TEST_RUNNER_RELIGHT_AR_MAPPING_TIMEOUT=${RELIGHT_AR_MAPPING_TIMEOUT:-180}"
  xcodebuild -workspace "$reconstruct_ui_repo/ios/Relight.xcworkspace"
  -scheme RelightUI -configuration Release
  -destination "platform=iOS,id=$reconstruct_ui_device"
  -derivedDataPath "$reconstruct_ui_derived"
  -resultBundlePath "$reconstruct_ui_results/RealARUIResults.xcresult"
  -parallel-testing-enabled NO
  -only-testing:RelightUITests/ReconstructARUITests/testRealARPlacementGesturesPipelinesTimingSaveAndRestore
  CODE_SIGN_STYLE=Automatic "DEVELOPMENT_TEAM=$reconstruct_ui_team"
  ONLY_ACTIVE_ARCH=YES)
if [[ "${RELIGHT_UI_ALLOW_PROVISIONING:-0}" == "1" ]]; then
  reconstruct_ui_command+=(-allowProvisioningUpdates)
fi
reconstruct_ui_command+=(test)
if [[ "$reconstruct_ui_dry" == "1" ]]; then
  printf '%q ' "${reconstruct_ui_command[@]}"
  printf '\n'
else
  mkdir -p "$reconstruct_ui_results"
  printf 'Real camera AR test: keep the iPhone unlocked, facing a textured scene; move it for mapping/relocalization. Results: %s\n' "$reconstruct_ui_results"
  "${reconstruct_ui_command[@]}" 2>&1 | tee "$reconstruct_ui_results/xcodebuild.log"
fi
