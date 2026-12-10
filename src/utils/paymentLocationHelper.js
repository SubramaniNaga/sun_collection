import * as Location from 'expo-location';
import { Alert, Linking, Platform } from 'react-native';

const openIosAppSettings = async () => {
  try {
    await Linking.openURL('app-settings:');
  } catch {
    await Linking.openSettings();
  }
};

const openLocationSettings = async () => {
  if (Platform.OS === 'ios') {
    await openIosAppSettings();
    return;
  }
  try {
    await Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS');
  } catch {
    await Linking.openSettings();
  }
};

/**
 * Use native Alert.alert instead of AppAlert (<Modal>) because payment screens
 * invoke this while <Modal visible={showPaymentModal}> is open; a root <Modal>
 * renders behind the active payment modal on Android.
 */
const promptNativeAlert = (title, message, buttons) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    Alert.alert(
      title,
      message,
      buttons.map((btn) => ({
        text: btn.text,
        style: btn.style,
        onPress: () => finish(btn.value),
      })),
      { cancelable: true, onDismiss: () => finish('cancel') },
    );
  });

/**
 * Ensures device location services are turned on before fetching coordinates.
 * On Android, invokes the system Location resolution dialog directly on top of
 * any open Modal first, falling back to native Alert + Location Settings.
 */
export async function ensureLocationServicesEnabled(t) {
  if (await Location.hasServicesEnabledAsync()) {
    return;
  }

  // First try Android's native "Turn on device location" dialog directly.
  if (Platform.OS === 'android') {
    try {
      await Location.enableNetworkProviderAsync();
    } catch {
      // User dismissed or resolution unavailable; fall through to prompt loop.
    }
    if (await Location.hasServicesEnabledAsync()) {
      return;
    }
  }

  for (;;) {
    const action = await promptNativeAlert(
      t('collection.locationServicesDisabled'),
      `${t('collection.enableLocation')}\n\n${t('collection.enableLocationThenRetry')}`,
      [
        { text: t('common.cancel'), style: 'cancel', value: 'cancel' },
        { text: t('collection.turnOnLocation'), value: 'turnOn' },
        { text: t('common.retry'), value: 'retry' },
      ],
    );

    if (action === 'cancel') {
      throw new Error('Location services are disabled - user cancelled');
    }

    if (action === 'turnOn') {
      if (Platform.OS === 'android') {
        let dialogResolved = false;
        try {
          await Location.enableNetworkProviderAsync();
          dialogResolved = await Location.hasServicesEnabledAsync();
        } catch {
          dialogResolved = false;
        }
        if (dialogResolved) return;
        await openLocationSettings();
      } else {
        await openIosAppSettings();
      }
      if (await Location.hasServicesEnabledAsync()) {
        return;
      }
      continue;
    }

    if (action === 'retry') {
      if (await Location.hasServicesEnabledAsync()) {
        return;
      }
      await promptNativeAlert(
        t('collection.locationServicesDisabled'),
        t('collection.locationStillDisabled'),
        [{ text: t('common.ok'), value: 'ok' }],
      );
    }
  }
}

export async function ensureForegroundLocationPermission(t) {
  let { status: permStatus } = await Location.getForegroundPermissionsAsync();
  if (permStatus !== 'granted') {
    const req = await Location.requestForegroundPermissionsAsync();
    permStatus = req.status;
  }

  while (permStatus !== 'granted') {
    const action = await promptNativeAlert(
      t('collection.locationPermissionDenied'),
      `${t('collection.enableLocationPermissionBody')}\n\n${t('collection.permissionThenRetry')}`,
      [
        { text: t('common.cancel'), style: 'cancel', value: 'cancel' },
        { text: t('collection.openAppSettings'), value: 'settings' },
        { text: t('common.retry'), value: 'retry' },
      ],
    );

    if (action === 'cancel') {
      throw new Error('Location permission denied - user cancelled');
    }

    if (action === 'settings') {
      if (Platform.OS === 'ios') {
        await openIosAppSettings();
      } else {
        await Linking.openSettings();
      }
      permStatus = (await Location.getForegroundPermissionsAsync()).status;
      continue;
    }

    if (action === 'retry') {
      permStatus = (await Location.getForegroundPermissionsAsync()).status;
      if (permStatus === 'granted') {
        return;
      }
      await promptNativeAlert(
        t('collection.locationPermissionDenied'),
        t('collection.permissionStillDenied'),
        [{ text: t('common.ok'), value: 'ok' }],
      );
    }
  }
}

/**
 * Captures current GPS coordinates for collection / Edai Varavu payments,
 * prompting to enable device location services or permissions when needed.
 */
export async function capturePaymentLocation({
  t,
  accuracy = Location.Accuracy.High,
  maxRetries = 2,
}) {
  await ensureLocationServicesEnabled(t);
  await ensureForegroundLocationPermission(t);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const locationData = await Location.getCurrentPositionAsync({
        accuracy,
        timeout: 20000,
        maximumAge: 10000,
        mayShowUserSettingsDialog: Platform.OS === 'android',
      });
      return {
        latitude: locationData.coords.latitude,
        longitude: locationData.coords.longitude,
      };
    } catch (err) {
      if (attempt >= maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

/** Ask user (above active Payment Modal) whether to submit without coordinates on GPS timeout. */
export async function confirmProceedWithoutLocation(t) {
  const result = await promptNativeAlert(
    t('collection.locationError'),
    t('collection.locationError'),
    [
      { text: t('common.cancel'), style: 'cancel', value: 'cancel' },
      { text: t('common.ok'), value: 'ok' },
    ],
  );
  return result === 'ok';
}
