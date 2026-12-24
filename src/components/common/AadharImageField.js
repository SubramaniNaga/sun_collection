import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { COLORS, SIZES } from '../../constants/theme';
import { useLanguage } from '../../store/LanguageContext';
import { getApiErrorMessage, showError } from '../../utils/alertService';
import { recordCrashlyticsError } from '../../utils/crashlytics';
import { pickFromCamera } from '../../utils/imagePickerHelper';
import ImagePreviewModal from './ImagePreviewModal';
import ImageProcessingLoader from './ImageProcessingLoader';

/**
 * Conditional `aadhar_image` upload field for collection payment forms.
 * Renders nothing when `aadharPresent === true`.
 */
const AadharImageField = ({
  aadharPresent,
  checking = false,
  checkError = '',
  value = null,
  onChange,
  error = '',
  disabled = false,
  required = true,
}) => {
  const { t } = useLanguage();
  const [picking, setPicking] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);

  if (checking) {
    return (
      <View style={styles.container}>
        <View style={styles.statusRow}>
          <ActivityIndicator size="small" color={COLORS.primary} />
          <Text style={styles.statusText}>{t('common.loading')}</Text>
        </View>
      </View>
    );
  }

  if (checkError) {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>{checkError}</Text>
      </View>
    );
  }

  if (aadharPresent !== false) {
    return null;
  }

  const handleCaptureAadhar = async () => {
    if (disabled || picking) return;
    Keyboard.dismiss();
    setPicking(true);
    try {
      const permissionResult = await ImagePicker.requestCameraPermissionsAsync();
      if (!permissionResult.granted) {
        showError(t('common.error'), t('customer.imageRequired'));
        return;
      }
      const image = await pickFromCamera();
      if (image) {
        onChange?.(image);
      }
    } catch (err) {
      recordCrashlyticsError(err, 'AadharCaptureError');
      showError(t('common.error'), getApiErrorMessage(err, t('customer.imageRequired')));
    } finally {
      setPicking(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>
        {t('customer.aadharImage')}{required ? <Text style={styles.required}> *</Text> : null}
      </Text>

      {value ? (
        <View style={styles.imagePreview}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => !picking && setPreviewVisible(true)}
            disabled={picking || disabled}
          >
            <Image source={{ uri: value.uri }} resizeMethod="resize" style={styles.image} />
            <View style={styles.previewHint}>
              <Ionicons name="expand-outline" size={12} color={COLORS.white} />
              <Text style={styles.previewHintText}>Preview</Text>
            </View>
          </TouchableOpacity>
          {!picking && !disabled && (
            <TouchableOpacity
              style={styles.removeImageButton}
              onPress={() => onChange?.(null)}
            >
              <Ionicons name="close-circle" size={24} color={COLORS.white} />
            </TouchableOpacity>
          )}
          {picking ? <ImageProcessingLoader message={t('common.processingImage')} /> : null}
        </View>
      ) : (
        <View style={styles.imageOptionsWrap}>
          {!picking ? (
            <TouchableOpacity
              style={[styles.captureButton, error ? styles.captureButtonError : null]}
              onPress={handleCaptureAadhar}
              disabled={disabled}
              activeOpacity={0.75}
            >
              <Ionicons name="camera" size={28} color={COLORS.primary} />
              <Text style={styles.captureText}>{t('customer.takePhoto')}</Text>
            </TouchableOpacity>
          ) : (
            <ImageProcessingLoader message={t('common.processingImage')} />
          )}
        </View>
      )}

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      <ImagePreviewModal
        visible={previewVisible}
        uri={value?.uri ?? null}
        title={t('customer.aadharImage')}
        onClose={() => setPreviewVisible(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginBottom: SIZES.margin,
  },
  label: {
    fontSize: SIZES.body2,
    fontWeight: '600',
    color: COLORS.primary,
    marginBottom: SIZES.base,
  },
  required: {
    color: COLORS.error,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  statusText: {
    fontSize: SIZES.body3,
    color: COLORS.text.secondary,
  },
  imageOptionsWrap: {
    minHeight: 96,
    justifyContent: 'center',
  },
  captureButton: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    backgroundColor: COLORS.lightGray,
    paddingVertical: 16,
    paddingHorizontal: 12,
  },
  captureButtonError: {
    borderColor: COLORS.error,
  },
  captureText: {
    marginTop: 6,
    fontSize: SIZES.body3,
    fontWeight: '500',
    color: COLORS.text.primary,
  },
  imagePreview: {
    position: 'relative',
    width: '100%',
    height: 150,
    borderRadius: SIZES.radius,
    overflow: 'hidden',
    backgroundColor: COLORS.lightGray,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  previewHint: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  previewHintText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: '600',
  },
  removeImageButton: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 12,
  },
  errorText: {
    marginTop: 6,
    fontSize: SIZES.body3,
    color: COLORS.error,
  },
});

export default AadharImageField;
