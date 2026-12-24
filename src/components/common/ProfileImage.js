import { useEffect, useState } from 'react';
import { Image } from 'react-native';
import { getImageUrl } from '../../api/apiClient';
import { IMAGES } from '../../constants/images';

/**
 * Renders a remote profile image with automatic fallback to
 * IMAGES.DEFAULT_PROFILE_PHOTO when the path is missing or fails to load.
 */
const ProfileImage = ({
  path,
  uri: uriProp,
  style,
  resizeMode = 'cover',
  fallbackSource = IMAGES.DEFAULT_PROFILE_PHOTO,
  ...props
}) => {
  const resolvedUri = uriProp || getImageUrl(path);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolvedUri]);

  const showFallback = !resolvedUri || failed;

  return (
    <Image
      source={showFallback ? fallbackSource : { uri: resolvedUri }}
      style={style}
      resizeMode={showFallback ? 'contain' : resizeMode}
      onError={(e) => {
        if (__DEV__ && resolvedUri) {
          console.warn(
            '[ProfileImage] Failed to load image:',
            resolvedUri,
            e?.nativeEvent?.error || '',
          );
        }
        setFailed(true);
      }}
      {...props}
    />
  );
};

export default ProfileImage;
