import {
  getCrashlytics,
  log as fbLog,
  recordError as fbRecordError,
  setAttributes as fbSetAttributes,
  setCrashlyticsCollectionEnabled,
  setUserId as fbSetUserId,
} from '@react-native-firebase/crashlytics';
import { Platform } from 'react-native';
import { APP_VERSION } from '../constants/appVersion';

let initialized = false;

function getCrashlyticsInstance() {
  if (Platform.OS === 'web') {
    return null;
  }
  try {
    return getCrashlytics();
  } catch {
    return null;
  }
}

function normalizeError(error, fallbackMessage = 'Unknown error') {
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === 'string' && error.trim()) {
    return new Error(error);
  }
  try {
    const message = error?.message || JSON.stringify(error) || fallbackMessage;
    return new Error(String(message));
  } catch {
    return new Error(fallbackMessage);
  }
}

function stringifyAttributes(attributes) {
  if (!attributes || typeof attributes !== 'object') {
    return null;
  }
  const result = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      result[String(key)] = value === null ? '' : String(value);
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Instantiate the React Native Firebase Crashlytics module so its global JS
 * error handler (`ErrorUtils`) and unhandled promise rejection tracker attach.
 */
export function initCrashlytics() {
  const instance = getCrashlyticsInstance();
  if (!instance) {
    return null;
  }

  if (!initialized) {
    initialized = true;
    try {
      if (!instance.isCrashlyticsCollectionEnabled) {
        Promise.resolve(setCrashlyticsCollectionEnabled(instance, true)).catch(() => {});
      }
      Promise.resolve(
        fbSetAttributes(instance, { app_version: String(APP_VERSION) }),
      ).catch(() => {});
    } catch {
      // Never let telemetry setup interrupt startup
    }
  }

  return instance;
}

/**
 * Attach or clear the authenticated user identifier and non-PII session context.
 */
export function setCrashlyticsUser(user) {
  const instance = initCrashlytics();
  if (!instance) return;

  try {
    const userId =
      user?.id ?? user?._id ?? user?.user_id ?? user?.employee_id ?? user?.mobile ?? '';
    Promise.resolve(fbSetUserId(instance, userId ? String(userId) : '')).catch(() => {});

    const attrs = stringifyAttributes({
      user_role: user?.role ?? user?.user_type ?? '',
      branch_id: user?.branch_id ?? user?.branchId ?? '',
      line_id: user?.line_id ?? user?.lineId ?? '',
    });
    if (attrs) {
      Promise.resolve(fbSetAttributes(instance, attrs)).catch(() => {});
    }
  } catch {
    // ignore telemetry errors
  }
}

/** Add a breadcrumb message to the current Crashlytics session. */
export function logCrashlytics(message) {
  const instance = initCrashlytics();
  if (!instance || message == null) return;

  try {
    fbLog(instance, String(message));
  } catch {
    // ignore
  }
}

/** Record a caught/non-fatal error with optional context name and string attributes. */
export function recordCrashlyticsError(error, jsErrorName, attributes) {
  const instance = initCrashlytics();
  if (!instance) return;

  try {
    const attrMap = stringifyAttributes(attributes);
    if (attrMap) {
      Promise.resolve(fbSetAttributes(instance, attrMap)).catch(() => {});
    }
    if (jsErrorName) {
      fbLog(instance, `[${jsErrorName}] ${error?.message || error || ''}`);
    }
    fbRecordError(instance, normalizeError(error), jsErrorName);
  } catch {
    // ignore
  }
}
