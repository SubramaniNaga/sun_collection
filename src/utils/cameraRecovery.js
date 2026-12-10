import AsyncStorage from '@react-native-async-storage/async-storage';
import { CommonActions } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import { recordCrashlyticsError } from './crashlytics';
import { compressImageAssetIfNeeded } from './imageCompression';

const STORAGE_KEY = '@pending_camera_recovery';
const MAX_RECOVERY_AGE_MS = 15 * 60 * 1000;

let restoredSession = null;
let recoveryPromise = null;

/**
 * Persist form draft right before launching an external camera/gallery Intent so
 * if Android kills the backgrounded app process for memory, the screen and
 * captured photo can be restored on relaunch.
 */
export async function savePendingCameraDraft({ screen, imageField, draft }) {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        screen,
        imageField,
        draft,
        savedAt: Date.now(),
      }),
    );
  } catch (e) {
    if (__DEV__) console.warn('[cameraRecovery] save failed:', e?.message);
  }
}

export async function clearPendingCameraDraft() {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Called once after authenticated navigation is ready. If Android destroyed the
 * app while an external camera/library Intent was open, retrieves the pending
 * ImagePicker result, compresses it, and navigates back to the interrupted form.
 */
export function recoverPendingCameraSessionIfAny(navigationRef) {
  if (!navigationRef?.isReady?.()) {
    return Promise.resolve(false);
  }
  if (recoveryPromise) {
    return recoveryPromise;
  }

  recoveryPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      await AsyncStorage.removeItem(STORAGE_KEY);

      const parsed = JSON.parse(raw);
      if (!parsed?.screen || !parsed?.savedAt) return false;
      if (Date.now() - parsed.savedAt > MAX_RECOVERY_AGE_MS) return false;

      let recoveredImage = null;
      try {
        const pending = await ImagePicker.getPendingResultAsync();
        if (pending && !pending.canceled && pending.assets?.length > 0) {
          recoveredImage = await compressImageAssetIfNeeded(pending.assets[0]);
        }
      } catch (e) {
        if (__DEV__) console.warn('[cameraRecovery] getPendingResultAsync failed:', e?.message);
        recordCrashlyticsError(e, 'CameraRecoveryPendingResultError', {
          screen: parsed.screen,
        });
      }

      restoredSession = {
        screen: parsed.screen,
        imageField: parsed.imageField,
        draft: parsed.draft || {},
        recoveredImage,
      };

      navigationRef.dispatch(
        CommonActions.navigate({
          name: 'Home',
          params: { screen: parsed.screen },
        }),
      );
      return true;
    } catch (e) {
      if (__DEV__) console.warn('[cameraRecovery] restore failed:', e?.message);
      recordCrashlyticsError(e, 'CameraRecoveryRestoreError');
      await clearPendingCameraDraft();
      return false;
    } finally {
      recoveryPromise = null;
    }
  })();

  return recoveryPromise;
}

/** Read and clear the pending restored draft for `screenName` on mount. */
export function consumeRestoredCameraDraft(screenName) {
  if (!restoredSession || restoredSession.screen !== screenName) {
    return null;
  }
  const session = restoredSession;
  restoredSession = null;
  return session;
}
