import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, SIZES } from '../../constants/theme';
import { useLanguage } from '../../store/LanguageContext';
import VoiceMicButton from './VoiceMicButton';

export const DEFAULT_SEARCH_BY_FIELDS = ['customer_no', 'customer_name', 'customer_phone'];

/**
 * Full-width search bar with a compact icon-only left dropdown for choosing
 * Customer No, Customer Name, or Customer Phone. Dropdown opens from the
 * icon button; tapping the text field focuses it directly.
 */
const SearchByInput = ({
  value,
  onChangeText,
  searchBy,
  onSearchByChange,
  onSubmitEditing,
  containerStyle,
  inputStyle,
  inHeader = false,
  trailingContent = null,
  inputRef: externalInputRef = null,
  onFocus: externalOnFocus = null,
}) => {
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const barRef = useRef(null);
  const inputRef = useRef(null);

  const setMergedInputRef = useCallback(
    (node) => {
      inputRef.current = node;
      if (typeof externalInputRef === 'function') {
        externalInputRef(node);
      } else if (externalInputRef && typeof externalInputRef === 'object') {
        externalInputRef.current = node;
      }
    },
    [externalInputRef],
  );

  const options = useMemo(
    () => [
      {
        label: t('collection.customerNo'),
        value: 'customer_no',
        icon: 'id-card-outline',
      },
      {
        label: t('collection.customerName'),
        value: 'customer_name',
        icon: 'person-outline',
      },
      {
        label: t('collection.customerPhone'),
        value: 'customer_phone',
        icon: 'call-outline',
      },
    ],
    [t],
  );

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === searchBy) || options[0],
    [options, searchBy],
  );

  const openDropdown = useCallback(() => {
    requestAnimationFrame(() => {
      if (barRef.current?.measureInWindow) {
        barRef.current.measureInWindow((x, y, width, height) => {
          setAnchor({ x, y, width, height });
          setDropdownOpen(true);
        });
        return;
      }
      setDropdownOpen(true);
    });
  }, []);

  const handleFocus = useCallback(
    (event) => {
      externalOnFocus?.(event);
    },
    [externalOnFocus],
  );

  const handleSelect = useCallback(
    (nextValue) => {
      onSearchByChange?.(nextValue);
      setDropdownOpen(false);
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    },
    [onSearchByChange],
  );

  const dropdownTop =
    anchor.y + (Platform.OS === 'android' ? insets.top : 0) + anchor.height + 6;
  const dropdownLeft = Math.max(8, Math.min(anchor.x, windowWidth - 198));

  return (
    <>
      <View
        ref={barRef}
        collapsable={false}
        style={[
          styles.searchContainer,
          inHeader && styles.searchContainerHeader,
          containerStyle,
        ]}
      >
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={openDropdown}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={selectedOption?.label}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <Ionicons
            name={selectedOption?.icon || 'id-card-outline'}
            size={18}
            color={COLORS.primary}
          />
          <Ionicons name="chevron-down" size={14} color={COLORS.primary} />
        </TouchableOpacity>
        <View style={styles.divider} />
        <TextInput
          ref={setMergedInputRef}
          style={[styles.input, inputStyle]}
          placeholder={selectedOption?.label || t('common.search')}
          placeholderTextColor={COLORS.text.tertiary}
          value={value}
          onChangeText={onChangeText}
          onFocus={handleFocus}
          keyboardType={searchBy === 'customer_phone' ? 'phone-pad' : 'default'}
          returnKeyType="search"
          onSubmitEditing={onSubmitEditing}
          multiline={false}
          numberOfLines={1}
          underlineColorAndroid="transparent"
        />
        <VoiceMicButton value={value} onChangeText={onChangeText} />
        {String(value || '').length > 0 && !trailingContent ? (
          <TouchableOpacity
            onPress={() => onChangeText?.('')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.clearBtn}
          >
            <Ionicons name="close-circle" size={16} color={COLORS.text.secondary} />
          </TouchableOpacity>
        ) : null}
        {trailingContent}
      </View>

      <Modal
        transparent
        animationType="fade"
        visible={dropdownOpen}
        onRequestClose={() => setDropdownOpen(false)}
        statusBarTranslucent
      >
        <View style={styles.dropdownRoot} pointerEvents="box-none">
          <Pressable
            style={styles.dropdownDismiss}
            onPress={() => setDropdownOpen(false)}
          />
          <View
            pointerEvents="auto"
            style={[
              styles.dropdownMenu,
              {
                top: inHeader ? Math.max(insets.top + 60, dropdownTop) : dropdownTop,
                left: dropdownLeft,
              },
            ]}
          >
            {options.map((option) => {
              const isSelected = searchBy === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => handleSelect(option.value)}
                  style={[
                    styles.dropdownOption,
                    isSelected && styles.dropdownOptionSelected,
                  ]}
                >
                  <Ionicons
                    name={option.icon}
                    size={18}
                    color={isSelected ? COLORS.primary : COLORS.text.secondary}
                    style={styles.dropdownOptionIcon}
                  />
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
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.lightGray,
    borderRadius: SIZES.radius,
    paddingHorizontal: SIZES.base,
    height: 45,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  searchContainerHeader: {
    flex: 1,
    minWidth: 0,
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radius * 1.25,
    borderColor: 'rgba(255,255,255,0.35)',
    height: 40,
  },
  iconBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 6,
    height: '100%',
  },
  divider: {
    width: 1,
    height: 22,
    backgroundColor: COLORS.border,
    marginHorizontal: 6,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: SIZES.body3,
    color: COLORS.black,
    height: '100%',
    paddingVertical: 0,
  },
  clearBtn: {
    paddingLeft: 4,
    justifyContent: 'center',
    alignItems: 'center',
  },
  dropdownRoot: {
    flex: 1,
  },
  dropdownDismiss: {
    ...StyleSheet.absoluteFillObject,
  },
  dropdownMenu: {
    position: 'absolute',
    width: 190,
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
    paddingHorizontal: 12,
    paddingVertical: 11,
    minHeight: 42,
  },
  dropdownOptionSelected: {
    backgroundColor: 'rgba(29, 126, 226, 0.08)',
  },
  dropdownOptionIcon: {
    marginRight: 10,
  },
  dropdownOptionText: {
    flex: 1,
    fontSize: SIZES.body3,
    color: COLORS.black,
  },
  dropdownOptionTextSelected: {
    fontWeight: '600',
    color: COLORS.primary,
  },
});

export default SearchByInput;
