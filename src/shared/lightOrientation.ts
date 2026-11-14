import type { Quaternion } from '../../modules/spatial-relight/src/types';

export interface LightAngles { yaw: number; pitch: number; roll: number }

const radians = Math.PI / 180;

/** Intrinsic Y-X-Z rotations. The emitter faces local -Z and roll spins its face. */
export function lightQuaternion({ yaw, pitch, roll }: LightAngles): Quaternion {
  const y = yaw * radians / 2, x = pitch * radians / 2, z = roll * radians / 2;
  const cy = Math.cos(y), sy = Math.sin(y), cx = Math.cos(x), sx = Math.sin(x), cz = Math.cos(z), sz = Math.sin(z);
  return [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
}

export function lightAngles([x, y, z, w]: Quaternion, preferredRoll = 0): LightAngles {
  const sinPitch = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  const pitch = Math.asin(sinPitch) / radians;
  if (Math.abs(sinPitch) > 0.999999) {
    // When the emitter faces straight down or up, roll and yaw describe the same
    // axis. Keep the user's roll so dragging the rectangle does not reset its slider.
    const combined = Math.atan2(2 * (w * y - x * z), 1 - 2 * (y * y + z * z)) / radians;
    const yaw = combined + Math.sign(sinPitch) * preferredRoll;
    return { pitch, yaw: yaw > 180 ? yaw - 360 : yaw < -180 ? yaw + 360 : yaw, roll: preferredRoll };
  }
  return {
    yaw: Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) / radians,
    pitch,
    roll: Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z)) / radians,
  };
}
