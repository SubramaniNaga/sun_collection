import * as FileSystemLegacy from 'expo-file-system/legacy';
import { recordCrashlyticsError } from './crashlytics';

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const EXT_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

function inferExtensionFromName(name) {
  const clean = String(name || '').split('?')[0].trim();
  const match = clean.match(/\.([a-zA-Z0-9]+)$/);
  return match ? match[1].toLowerCase() : '';
}

function inferImageMime(rawAsset, uri, fileName) {
  const rawMime =
    (typeof rawAsset?.mimeType === 'string' && rawAsset.mimeType.includes('/')
      ? rawAsset.mimeType
      : null) ||
    (typeof rawAsset?.type === 'string' && rawAsset.type.includes('/')
      ? rawAsset.type
      : null);

  if (rawMime) {
    return rawMime.toLowerCase();
  }

  const ext = inferExtensionFromName(fileName) || inferExtensionFromName(uri);
  return EXT_TO_MIME[ext] || 'image/jpeg';
}

/**
 * Normalize an ImagePicker asset or URI string into a valid React Native
 * FormData file part `{ uri, name, type }` with consistent filename extension
 * and MIME type.
 */
export function buildImageFilePart(assetOrUri, fallbackName = 'image.jpg') {
  const isObject = assetOrUri && typeof assetOrUri === 'object';
  const uri = isObject
    ? assetOrUri.uri || assetOrUri.localUri
    : typeof assetOrUri === 'string'
      ? assetOrUri
      : '';

  if (!uri) {
    return null;
  }

  const rawName =
    (isObject && (assetOrUri.fileName || assetOrUri.name)) ||
    String(uri).split('/').pop()?.split('?')[0] ||
    '';

  const type = inferImageMime(isObject ? assetOrUri : null, uri, rawName);
  const expectedExt = MIME_TO_EXT[type] || 'jpg';

  let name = String(rawName || fallbackName).trim() || fallbackName;
  if (!inferExtensionFromName(name)) {
    name = `${name}.${expectedExt}`;
  }

  return { uri: String(uri), name, type };
}

function extractFormDataParts(formData) {
  if (!formData) return [];
  if (Array.isArray(formData._parts)) return formData._parts;
  if (typeof formData.getParts === 'function') {
    return formData.getParts().map((part) => [part.fieldName, part]);
  }
  return [];
}

/**
 * Verify any local `file://` attachments in a FormData object exist and are
 * non-empty before Android OkHttp attempts to stream them (prevents opaque
 * `TypeError: Network request failed` when cache files were evicted).
 */
export async function validateFormDataFiles(formData) {
  const parts = extractFormDataParts(formData);
  for (const [fieldName, value] of parts) {
    if (!value || typeof value !== 'object' || !('uri' in value)) {
      continue;
    }

    const uri = typeof value.uri === 'string' ? value.uri.trim() : '';
    if (!uri) {
      const err = new Error('Selected file is missing. Please select it again.');
      recordCrashlyticsError(err, 'InvalidFormDataFileUri', { field: String(fieldName || '') });
      throw err;
    }

    if (uri.startsWith('file://') || uri.startsWith('/')) {
      try {
        const info = await FileSystemLegacy.getInfoAsync(uri, { size: true });
        if (!info?.exists || info.size === 0) {
          const err = new Error(
            'Selected image file is no longer available. Please capture or choose it again.',
          );
          recordCrashlyticsError(err, 'MissingFormDataFile', {
            field: String(fieldName || ''),
            exists: Boolean(info?.exists),
            size: info?.size ?? 0,
          });
          throw err;
        }
      } catch (err) {
        if (err?.message?.includes('Selected image file')) {
          throw err;
        }
        // Ignore stat failures on restricted URIs and let upload attempt proceed
      }
    }
  }
}
