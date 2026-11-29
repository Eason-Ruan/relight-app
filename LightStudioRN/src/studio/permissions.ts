import type { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';

export type PermissionKey = 'camera' | 'photos' | 'location';

/** iOS 只会给到 granted / denied / undetermined，相册另有 limited（仅选中的照片）。 */
export type PermissionState = 'granted' | 'limited' | 'denied' | 'undetermined' | 'unknown';

export type PermissionRow = {
  key: PermissionKey;
  title: string;
  description: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
};

export const permissionKeys: PermissionKey[] = ['camera', 'photos', 'location'];

function fromStatus(status: string, limited = false): PermissionState {
  if (status === 'granted') return limited ? 'limited' : 'granted';
  if (status === 'denied') return 'denied';
  if (status === 'undetermined') return 'undetermined';
  return 'unknown';
}

export async function readPermission(key: PermissionKey): Promise<PermissionState> {
  if (key === 'camera') return fromStatus((await ImagePicker.getCameraPermissionsAsync()).status);
  if (key === 'photos') {
    const result = await ImagePicker.getMediaLibraryPermissionsAsync();
    return fromStatus(result.status, result.accessPrivileges === 'limited');
  }
  return fromStatus((await Location.getForegroundPermissionsAsync()).status);
}

export async function readPermissions(): Promise<Record<PermissionKey, PermissionState>> {
  const entries = await Promise.all(
    permissionKeys.map(async (key) => {
      try {
        return [key, await readPermission(key)] as const;
      } catch {
        return [key, 'unknown'] as const;
      }
    }),
  );
  return Object.fromEntries(entries) as Record<PermissionKey, PermissionState>;
}

export async function requestPermission(key: PermissionKey): Promise<PermissionState> {
  if (key === 'camera') return fromStatus((await ImagePicker.requestCameraPermissionsAsync()).status);
  if (key === 'photos') {
    const result = await ImagePicker.requestMediaLibraryPermissionsAsync();
    return fromStatus(result.status, result.accessPrivileges === 'limited');
  }
  return fromStatus((await Location.requestForegroundPermissionsAsync()).status);
}

export function countGranted(states: Record<PermissionKey, PermissionState>) {
  return permissionKeys.filter((key) => states[key] === 'granted' || states[key] === 'limited').length;
}
