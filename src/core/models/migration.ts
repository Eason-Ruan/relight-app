import type {LightingSnapshotDTO, LightSnapshotDTO, LightParametersDTO, RGB} from './lighting';
import {validateLightingSnapshot} from './validation';
import {srgbToLinear} from '../../shared/color';

/** Match the ID convention used before photo projects stored the light kind. */
export function legacyPhotoKind(light: LightSnapshotDTO) {
  if (light.photoAppearance) return light.photoAppearance.kind;
  if (/(?:^|-)point(?:-|$)/.test(light.lightId)) return 'point';
  if (/(?:^|-)spot(?:-|$)/.test(light.lightId)) return 'spot';
  return 'area';
}

export function lightParameters(light: LightSnapshotDTO): LightParametersDTO {
  const kind = light.kind ?? (light.space === 'arWorld' ? 'point' : legacyPhotoKind(light));
  const enabled = light.enabled ?? true;
  const softness = light.softness ?? light.photoAppearance?.softness ?? 0.5;
  if (kind === 'area') {
    const size = light.photoAppearance?.areaSize;
    const legacySide = size === undefined ? undefined : Math.max(0.02, size);
    return {
      kind, enabled, softness,
      areaWidth: light.areaWidth ?? legacySide ?? (light.space === 'arWorld' ? 0.6 : 0.3),
      areaHeight: light.areaHeight ?? legacySide ?? (light.space === 'arWorld' ? 0.4 : 0.2),
    };
  }
  if (kind === 'spot') return {kind, enabled, coneAngleDeg: light.coneAngleDeg ?? 45, softness};
  return {kind, enabled};
}

function decodeLegacyRGB([r, g, b]: RGB): RGB {
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** Migrate only the new revision. Historical records retain their original schema and color encoding. */
export function migrateLightingSnapshot(snapshot: LightingSnapshotDTO): LightingSnapshotDTO {
  validateLightingSnapshot(snapshot);
  if (snapshot.schemaVersion === 2) return snapshot;
  const lights = snapshot.lights.map(light => {
    const shape = lightParameters(light);
    const converted = light.space === 'imageUV' && light.colorTransformVersion === 'linear-srgb-v1' && light.colorMode === 'rgb'
      ? {colorInputRGB: decodeLegacyRGB(light.colorInputRGB), colorLinearRGB: decodeLegacyRGB(light.colorLinearRGB), colorTransformVersion: 'srgb-ui-to-linear-v1'}
      : {};
    // v1 snapshots passed validation above and contain no shape-specific v2 fields.
    return {...light, ...shape, ...converted};
  });
  const migrated = {...snapshot, schemaVersion: 2, lights};
  validateLightingSnapshot(migrated);
  return migrated;
}
