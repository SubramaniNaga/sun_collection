import { Ionicons } from '@expo/vector-icons';
import { useCallback, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, SIZES } from '../../constants/theme';
import { useLanguage } from '../../store/LanguageContext';

/**
 * Header calendar icon button with active-filter indicator dot and anchored
 * day-selection dropdown positioned cleanly below the header bar.
 */
const HeaderDayFilter = ({ value, onValueChange, options = [] }) => {
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const iconRef = useRef(null);

  const openMenu = useCallback(() => {
    Keyboard.dismiss();
    requestAnimationFrame(() => {
      if (iconRef.current?.measureInWindow) {
        iconRef.current.measureInWindow((x, y, width, height) => {
          setAnchor({ x, y, width, height });
          setOpen(true);
        });
        return;
      }
      setOpen(true);
    });
  }, []);

  const minTop = insets.top + 60;
  const top = Math.max(
    minTop,
    Math.min(
      anchor.y + (Platform.OS === 'android' ? insets.top : 0) + anchor.height + 6,
      Math.max(minTop, windowHeight - 340),
    ),
  );
  const left = Math.max(
    8,
    Math.min(anchor.x + anchor.width - 176, windowWidth - 184),
  );

  return (
    <>
      <View ref={iconRef} collapsable={false}>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={openMenu}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={t('customer.registerDay')}
        >
          <Ionicons name="calendar-outline" size={22} color={COLORS.white} />
          {Boolean(value) ? <View style={styles.activeDot} /> : null}
        </TouchableOpacity>
      </View>

      <Modal
        transparent
        animationType="fade"
        visible={open}
        onRequestClose={() => setOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.dropdownRoot} pointerEvents="box-none">
          <Pressable
            style={styles.dropdownDismiss}
            onPress={() => setOpen(false)}
          />
          <View pointerEvents="auto" style={[styles.dropdownMenu, { top, left }]}>
            {options.map((option) => {
              const isSelected = value === option.value;
              return (
                <Pressable
                  key={option.value || 'all'}
                  onPress={() => {
                    onValueChange?.(option.value);
                    setOpen(false);
                  }}
                  style={[
                    styles.dropdownOption,
                    isSelected && styles.dropdownOptionSelected,
                  ]}
                >
                  <Text
                    style={[
                      styles.dropdownOptionText,
                      isSelected && styles.dropdownOptionTextSelected,
                    ]}
                    numberOfLines={1}
                  >
                    {option.label}
                  </Text>
                  {isSelected ? (
                    <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  iconButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  activeDot: {
    position: 'absolute',
    top: 7,
    right: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#FACC15',
    borderWidth: 1,
    borderColor: COLORS.statusBar,
  },
  dropdownRoot: {
    flex: 1,
  },
  dropdownDismiss: {
    ...StyleSheet.absoluteFillObject,
  },
  dropdownMenu: {
    position: 'absolute',
    width: 176,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radius,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    zIndex: 20,
  },
  dropdownOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 40,
  },
  dropdownOptionSelected: {
    backgroundColor: 'rgba(29, 126, 226, 0.06)',
  },
  dropdownOptionText: {
    flex: 1,
    fontSize: SIZES.body3,
    color: COLORS.black,
    marginRight: 8,
  },
  dropdownOptionTextSelected: {
    fontWeight: '600',
    color: COLORS.primary,
  },
});

export default HeaderDayFilter;
