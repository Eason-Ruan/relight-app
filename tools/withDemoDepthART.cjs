const {withXcodeProject} = require('expo/config-plugins');
const {files} = require('../assets/depthart/manifest.json');

const phaseName = 'Bundle verified DepthART models';
const resources = [...Object.keys(files), 'manifest.json', 'LICENSE', 'NOTICE'];
const source = '$(SRCROOT)/..';
const destination = '$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/DepthART';

function addDepthARTResources(project) {
  const {uuid, firstTarget} = project.getFirstTarget();
  const inputPaths = ['tools/depthart_assets.py', 'tools/fetch_model.py', ...resources.map(file => 'assets/depthart/' + file)]
      .map(path => '"' + source + '/' + path + '"');
  const outputPaths = resources.map(file => '"' + destination + '/' + file + '"');
  const existing = firstTarget.buildPhases.find(phase => phase.comment === phaseName);
  if (existing) {
    const phase = project.hash.project.objects.PBXShellScriptBuildPhase[existing.value];
    phase.inputPaths = inputPaths;
    phase.outputPaths = outputPaths;
    return;
  }
  project.addBuildPhase([], 'PBXShellScriptBuildPhase', phaseName, uuid, {
    shellPath: '/bin/sh', inputPaths, outputPaths,
    shellScript: 'python3 "$SRCROOT/../tools/depthart_assets.py" bundle --output "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/DepthART"',
  });
}

module.exports = config => withXcodeProject(config, mod => {
  addDepthARTResources(mod.modResults);
  return mod;
});
module.exports.addDepthARTResources = addDepthARTResources;
