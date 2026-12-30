import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import apiServices from '../../api/services/apiServices';
import AadharImageField from '../../components/common/AadharImageField';
import Button from '../../components/common/Button';
import FormPicker from '../../components/common/FormPicker';
import Header from '../../components/common/Header';
import ImagePreviewModal from '../../components/common/ImagePreviewModal';
import ImageProcessingLoader from '../../components/common/ImageProcessingLoader';
import Input from '../../components/common/Input';
import SearchByInput from '../../components/common/SearchByInput';
import VoiceMicButton from '../../components/common/VoiceMicButton';
import { applyCalendarTimezoneFromResponse } from '../../config/appToggles';
import { COLORS, SIZES } from '../../constants/theme';
import { DEBOUNCE_MS_DEFAULT } from '../../hooks/useDebouncedValue';
import { useLanguage } from '../../store/LanguageContext';
import { useAadharCheck } from '../../utils/aadharCollectionHelper';
import { getApiErrorMessage, showError, showErrorWithRetry, showSuccess } from '../../utils/alertService';
import { clampAmountAgainstLimit, exceedsAmountLimit, formatCurrency } from '../../utils/amountFormatters';
import { guardAttendanceGatedEntry } from '../../utils/attendanceEntryGate';
import { clearPendingCameraDraft, consumeRestoredCameraDraft, savePendingCameraDraft } from '../../utils/cameraRecovery';
import { getRegisterDayNameFromDate } from '../../utils/dateFormatter';
import { buildImageFilePart } from '../../utils/formDataHelper';
import { pickFromCamera, pickFromLibrary } from '../../utils/imagePickerHelper';
import { findLoanTypeOption, mapLoanTypesToOptions, resolveAgentLoanDefaults } from '../../utils/loanTypeHelper';
import { safeGoBack } from '../../utils/navigationHelpers';

const sanitizePhoneDigits = (raw) => {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.slice(0, 10);
};

const CustomerWithLoanScreen = ({ navigation }) => {
  const { t, language } = useLanguage();
  const insets = useSafeAreaInsets();
  const {
    aadharPresent,
    aadharCheckLoading,
    aadharCheckError,
    checkAadharStatus,
    resetAadharState,
  } = useAadharCheck();

  // New vs Existing
  const [customerType, setCustomerType] = useState('New');
  const [existingSearch, setExistingSearch] = useState('');
  const [searchBy, setSearchBy] = useState('customer_no');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResult, setSearchResult] = useState(null);
  const [searchError, setSearchError] = useState(null);
  const searchDebounceRef = useRef(null);
  const searchRequestIdRef = useRef(0);
  const pickingImageRef = useRef(false);
  const [pickingImageType, setPickingImageType] = useState(null);
  const [showExistingLoanForm, setShowExistingLoanForm] = useState(false);
  const [existingListExpanded, setExistingListExpanded] = useState(true);
  // console.log('searchResult', searchResult);
  const dismissKeyboard = useCallback(() => {
    Keyboard.dismiss();
  }, []);

  const resetExistingLoanEntryFields = useCallback((customer = null) => {
    setLoanAmount('');
    setAathayamAmount('');
    setMagimaiAmount('');
    setAadharImage(null);
    setCustomerPhoto(null);
    setAddressProof(null);
    resetAadharState();
    setCustomerPhone(sanitizePhoneDigits(customer?.customer_phone));
    setAdditionalNumber(
      sanitizePhoneDigits(customer?.additional_customer_phone ?? customer?.additional_number),
    );
    setErrors({});
  }, [resetAadharState]);

  /** Show check-in popup on field interaction; returns true when allowed. */
  const ensureCheckedInForInteraction = useCallback(() => {
    if (guardAttendanceGatedEntry(t)) return true;
    dismissKeyboard();
    return false;
  }, [t, dismissKeyboard]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && pickingImageRef.current) {
        pickingImageRef.current = false;
        dismissKeyboard();
      }
    });
    return () => subscription.remove();
  }, [dismissKeyboard]);

  // Form states
  const [customerPhone, setCustomerPhone] = useState('');
  const [additionalNumber, setAdditionalNumber] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [cityId, setCityId] = useState('');
  const [cityOptions, setCityOptions] = useState([]);
  const [citiesLoading, setCitiesLoading] = useState(false);
  const [cityPickerVisible, setCityPickerVisible] = useState(false);
  const [showAddCityModal, setShowAddCityModal] = useState(false);
  const [newCityName, setNewCityName] = useState('');
  const [addingCity, setAddingCity] = useState(false);
  const [addCityError, setAddCityError] = useState('');
  const addCityInputRef = useRef(null);
  const kasvRef = useRef(null);
  const scrollViewRef = useRef(null);
  const stepYRef = useRef({});
  const stepNodeRefs = useRef({});
  const keyboardHeightRef = useRef(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const navOpenedRef = useRef(null);
  const navContextRef = useRef({});
  const phoneAutoAdvancedRef = useRef(false);
  const additionalNumberAutoAdvancedRef = useRef(false);
  const loanPeriodRef = useRef(null);
  const phoneRef = useRef(null);
  const additionalNumberRef = useRef(null);
  const nameRef = useRef(null);
  const addressRef = useRef(null);
  const loanAmountRef = useRef(null);
  const aathayamRef = useRef(null);
  const magimaiRef = useRef(null);
  const existingSearchRef = useRef(null);

  useEffect(() => {
    const onShow = (event) => {
      const height = event?.endCoordinates?.height ?? 0;
      keyboardHeightRef.current = height;
      setKeyboardHeight(height);
    };
    const onHide = () => {
      keyboardHeightRef.current = 0;
      setKeyboardHeight(0);
    };
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const [loanTypePickerOpen, setLoanTypePickerOpen] = useState(false);
  const [registerDayPickerOpen, setRegisterDayPickerOpen] = useState(false);
  const [loanAmount, setLoanAmount] = useState('');
  /** Aathayam — sent as `processing_fees` */
  const [aathayamAmount, setAathayamAmount] = useState('');
  /** Magimai — sent as `intrest_amount` */
  const [magimaiAmount, setMagimaiAmount] = useState('');
  const [loanTypeId, setLoanTypeId] = useState('');
  const [loanPeriod, setLoanPeriod] = useState('');
  const [addressLatitude, setAddressLatitude] = useState('');
  const [addressLongitude, setAddressLongitude] = useState('');
  // Loan types from API (for dropdown)
  const [loanTypeOptions, setLoanTypeOptions] = useState([]);
  const [loanTypesLoading, setLoanTypesLoading] = useState(false);
  const [isLoanTypeDisabled, setIsLoanTypeDisabled] = useState(false);
  const [isLoanPeriodDisabled, setIsLoanPeriodDisabled] = useState(false);
  const loanTypeOptionsRef = useRef([]);
  const loanTypeIdRef = useRef('');
  loanTypeOptionsRef.current = loanTypeOptions;
  loanTypeIdRef.current = loanTypeId;

  // File states
  const [aadharImage, setAadharImage] = useState(null);
  const [customerPhoto, setCustomerPhoto] = useState(null);
  const [addressProof, setAddressProof] = useState(null);
  const [searchedCustomerId, setSearchedCustomerId] = useState(null);
  // console.log('searchedCustomerId', searchedCustomerId);
  // UI states
  const [loading, setLoading] = useState(false);
  const [isCapturingLocation, setIsCapturingLocation] = useState(false);
  const [errors, setErrors] = useState({});
  const restoredFromCameraRef = useRef(false);
  const skipNextExistingSearchRef = useRef(false);
  const restoredRegisterDayRef = useRef(false);
  const [previewImage, setPreviewImage] = useState(null);
  const [registerDay, setRegisterDay] = useState(() => getRegisterDayNameFromDate());
  const [serverRegisterDay, setServerRegisterDay] = useState(() => getRegisterDayNameFromDate());
  const registerDayOptions = useMemo(
    () => [
      { label: 'Monday', value: 'Monday' },
      { label: 'Tuesday', value: 'Tuesday' },
      { label: 'Wednesday', value: 'Wednesday' },
      { label: 'Thursday', value: 'Thursday' },
      { label: 'Friday', value: 'Friday' },
      { label: 'Saturday', value: 'Saturday' },
      { label: 'Sunday', value: 'Sunday' },
    ],
    [],
  );
  const loanDayOptions = registerDayOptions;

  const loadCities = useCallback(async () => {
    setCitiesLoading(true);
    try {
      const list = await apiServices.city.getActiveList();
      const options = (Array.isArray(list) ? list : []).map((item) => ({
        label: String(item.city_name ?? '').trim(),
        value: String(item.id),
      })).filter((item) => item.label);
      setCityOptions(options);
      return options;
    } catch (err) {
      setCityOptions([]);
      showError(t('common.error'), getApiErrorMessage(err, t('customer.loadingCities')));
      return [];
    } finally {
      setCitiesLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (customerType !== 'New') return undefined;
    loadCities();
    return undefined;
  }, [customerType, loadCities]);

  useEffect(() => {
    if (!showAddCityModal) return undefined;
    const timer = setTimeout(() => addCityInputRef.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, [showAddCityModal]);

  const handleOpenAddCity = () => {
    setNewCityName('');
    setAddCityError('');
    setShowAddCityModal(true);
  };

  const handleCloseAddCity = () => {
    if (addingCity) return;
    setShowAddCityModal(false);
    setNewCityName('');
    setAddCityError('');
    setTimeout(() => setCityPickerVisible(true), 350);
  };

  const handleAddCity = async () => {
    const name = String(newCityName || '').trim();
    if (!name) {
      setAddCityError(t('customer.cityNameRequired'));
      return;
    }
    setAddingCity(true);
    setAddCityError('');
    try {
      const res = await apiServices.city.create(name);
      const created = res?.data ?? res;
      const createdId = created?.id != null ? String(created.id) : '';
      const options = await loadCities();
      if (createdId) {
        setCityId(createdId);
      } else if (options.length) {
        const match = options.find(
          (opt) => opt.label.toLowerCase() === name.toLowerCase(),
        );
        if (match) setCityId(match.value);
      }
      if (errors.cityId) setErrors((prev) => ({ ...prev, cityId: null }));
      setShowAddCityModal(false);
      setNewCityName('');
      setTimeout(() => setCityPickerVisible(true), 350);
    } catch (err) {
      setAddCityError(getApiErrorMessage(err, t('errors.somethingWentWrong')));
    } finally {
      setAddingCity(false);
    }
  };

  // Restore form + pending camera photo if Android killed the process while Camera was open
  useEffect(() => {
    const restored = consumeRestoredCameraDraft('CustomerWithLoan');
    if (!restored) return;

    const { draft = {}, imageField, recoveredImage } = restored;
    restoredFromCameraRef.current = true;
    if (draft.customerType) setCustomerType(draft.customerType);
    if (draft.loanTypeId) setLoanTypeId(draft.loanTypeId);
    if (draft.loanPeriod) setLoanPeriod(draft.loanPeriod);
    if (draft.registerDay) {
      restoredRegisterDayRef.current = true;
      setRegisterDay(draft.registerDay);
    }
    if (draft.customerPhone != null) setCustomerPhone(draft.customerPhone);
    if (draft.additionalNumber != null) setAdditionalNumber(draft.additionalNumber);
    if (draft.customerName != null) setCustomerName(draft.customerName);
    if (draft.customerAddress != null) setCustomerAddress(draft.customerAddress);
    if (draft.cityId != null) setCityId(draft.cityId);
    if (draft.loanAmount != null) setLoanAmount(draft.loanAmount);
    if (draft.aathayamAmount != null) setAathayamAmount(draft.aathayamAmount);
    if (draft.magimaiAmount != null) setMagimaiAmount(draft.magimaiAmount);
    if (draft.aadharImage) setAadharImage(draft.aadharImage);
    if (draft.customerPhoto) setCustomerPhoto(draft.customerPhoto);
    if (draft.addressProof) setAddressProof(draft.addressProof);
    if (draft.existingSearch) {
      skipNextExistingSearchRef.current = true;
      setExistingSearch(draft.existingSearch);
    }
    if (draft.searchResult) setSearchResult(draft.searchResult);
    if (draft.searchedCustomerId != null) setSearchedCustomerId(draft.searchedCustomerId);
    if (draft.showExistingLoanForm != null) setShowExistingLoanForm(Boolean(draft.showExistingLoanForm));
    if (draft.existingListExpanded != null) setExistingListExpanded(Boolean(draft.existingListExpanded));
    if (recoveredImage) {
      if (imageField === 'aadhar') setAadharImage(recoveredImage);
      else if (imageField === 'customer') setCustomerPhoto(recoveredImage);
      else if (imageField === 'address') setAddressProof(recoveredImage);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        try {
          const res = await apiServices.app.getVersion({ skipGlobalLoader: true });
          if (!cancelled) applyCalendarTimezoneFromResponse(res);
        } catch {
          // Fall back to cached server_date or device date
        }
        if (!cancelled) {
          setServerRegisterDay(getRegisterDayNameFromDate());
        }
      })();
      return () => { cancelled = true; };
    }, []),
  );
  // Fetch loan types from API when New or Existing loan creation form appears
  useEffect(() => {
    const isNewFormVisible = customerType === 'New';
    const isExistingFormVisible = customerType === 'Existing' && showExistingLoanForm;
    const needsFallbackForExistingSearch =
      customerType === 'Existing' && !showExistingLoanForm && loanTypeOptionsRef.current.length === 0;

    if (!isNewFormVisible && !isExistingFormVisible && !needsFallbackForExistingSearch) {
      return undefined;
    }

    let cancelled = false;
    setLoanTypesLoading(true);
    apiServices.loan
      .getLoanTypesByLine()
      .then(async (list) => {
        if (cancelled) return;
        const options = mapLoanTypesToOptions(list);
        setLoanTypeOptions(options);

        if (customerType === 'New') {
          const defaults = await resolveAgentLoanDefaults(options);
          if (cancelled) return;
          if (defaults.loanTypeId) {
            if (!restoredFromCameraRef.current) {
              setLoanTypeId(defaults.loanTypeId);
              if (defaults.loanPeriod) {
                setLoanPeriod(defaults.loanPeriod);
              }
            }
            setIsLoanTypeDisabled(defaults.disableType);
            setIsLoanPeriodDisabled(defaults.disablePeriod);
          }
          return;
        }

        // Existing customer flow: preserve user-selected loan type or fall back to agent default,
        // and always sync loanPeriod from the active loan type entry.
        const currentSelected = findLoanTypeOption(options, loanTypeIdRef.current);
        if (currentSelected) {
          if (!restoredFromCameraRef.current && currentSelected.loanPeriod) {
            setLoanPeriod(currentSelected.loanPeriod);
          }
          setIsLoanTypeDisabled(false);
          setIsLoanPeriodDisabled(Boolean(currentSelected.loanPeriod));
          return;
        }

        const defaults = await resolveAgentLoanDefaults(options);
        if (cancelled) return;
        if (!restoredFromCameraRef.current && defaults.loanTypeId) {
          setLoanTypeId(defaults.loanTypeId);
          setLoanPeriod(defaults.loanPeriod);
        }
        setIsLoanTypeDisabled(false);
        setIsLoanPeriodDisabled(Boolean(defaults.loanPeriod));
      })
      .catch((err) => {
        if (!cancelled) {
          setLoanTypeOptions([]);
          showError(t('common.error'), getApiErrorMessage(err, t('customer.loadingLoanTypes')));
        }
      })
      .finally(() => {
        if (!cancelled) setLoanTypesLoading(false);
      });
    return () => { cancelled = true; };
  }, [customerType, showExistingLoanForm, searchedCustomerId, t]);

  useEffect(() => {
    if (customerType !== 'Existing' || showExistingLoanForm) return undefined;
    if (loanTypeOptionsRef.current.length === 0) return undefined;
    let cancelled = false;
    const loadDefaults = async () => {
      const currentSelected = findLoanTypeOption(loanTypeOptionsRef.current, loanTypeIdRef.current);
      if (currentSelected) {
        if (!cancelled) {
          if (!restoredFromCameraRef.current && currentSelected.loanPeriod) {
            setLoanPeriod(currentSelected.loanPeriod);
          }
          setIsLoanTypeDisabled(false);
          setIsLoanPeriodDisabled(Boolean(currentSelected.loanPeriod));
        }
        return;
      }
      const defaults = await resolveAgentLoanDefaults(loanTypeOptionsRef.current);
      if (!cancelled) {
        if (!restoredFromCameraRef.current && defaults.loanTypeId) {
          setLoanTypeId(defaults.loanTypeId);
          setLoanPeriod(defaults.loanPeriod);
        }
        setIsLoanTypeDisabled(false);
        setIsLoanPeriodDisabled(Boolean(defaults.loanPeriod));
      }
    };
    loadDefaults();
    return () => { cancelled = true; };
  }, [customerType, showExistingLoanForm]);

  const runCustomerSearch = useCallback(async (query) => {
    const q = (query || existingSearch || '').trim();
    if (!q) {
      searchRequestIdRef.current += 1;
      setSearchLoading(false);
      setSearchResult(null);
      setSearchError(null);
      setShowExistingLoanForm(false);
      return;
    }
    const requestId = ++searchRequestIdRef.current;
    setSearchLoading(true);
    setSearchError(null);
    setShowExistingLoanForm(false);
    setSearchedCustomerId(null);
    try {
      // const lineId = await AsyncStorage.getItem('lineId');
      // const selectedLabel = loanTypeOptions.find((o) => o.value === loanTypeId)?.label ?? '';
      // const loanTypeFilter = String(selectedLabel).toLowerCase();
      // const filters = {};
      // if (loanTypeFilter === 'daily' || loanTypeFilter === 'weekly') {
      //   filters.loan_type = loanTypeFilter;
      // }
      // if (loanTypeFilter === 'weekly' && registerDay) {
      //   filters.register_day = registerDay;
      // }
      // const lineId = '22';
      const lineId = await AsyncStorage.getItem('lineId');
      const filters = {
        [searchBy]: q,
      };
      if (loanTypeId) {
        filters.loan_type = String(loanTypeId);
      }
      const selectedLabel = loanTypeOptionsRef.current.find((o) => o.value === loanTypeId)?.label ?? '';
      const loanTypeFilter = String(selectedLabel).toLowerCase();
      if (loanTypeFilter === 'weekly' && registerDay) {
        filters.register_day = registerDay;
      }
      const response = await apiServices.customer.searchCustomer(q, lineId, filters);
      if (requestId !== searchRequestIdRef.current) return;
      const data = response?.data ?? response;
      const normalizedResults = Array.isArray(data) ? data : data ? [data] : [];
      console.log('👤 CustomerWithLoan search count:', normalizedResults.length);
      normalizedResults.forEach((item, idx) => {
        console.log(
          `👤 [${idx}] id=${item?.id} name=${item?.customer_name} no=${item?.customer_no} open_loans=`,
          JSON.stringify(item?.open_loans),
        );
      });
      setSearchResult(normalizedResults);
      if (normalizedResults.length === 1) {
        const singleCustomer = normalizedResults[0];
        const singleCustomerHasOpenLoans = Array.isArray(singleCustomer?.open_loans) && singleCustomer.open_loans.length > 0;
        setSearchedCustomerId(singleCustomer?.id ?? null);
        resetExistingLoanEntryFields(singleCustomer);
        setShowExistingLoanForm(!singleCustomerHasOpenLoans);
        setExistingListExpanded(false);
        if (!singleCustomerHasOpenLoans) {
          void checkAadharStatus(
            singleCustomer?.loan_id ?? singleCustomer?.last_loan_id ?? null,
            { type: 'renewal', customerId: singleCustomer?.id },
          );
        }
      } else {
        setSearchedCustomerId(null);
        setShowExistingLoanForm(false);
        setExistingListExpanded(true);
      }
      if (!normalizedResults.length) setSearchError(t('customer.noCustomerFound'));
    } catch (err) {
      if (requestId !== searchRequestIdRef.current) return;
      setSearchResult(null);
      setSearchError(getApiErrorMessage(err, t('customer.searchFailed')));
    } finally {
      if (requestId === searchRequestIdRef.current) {
        setSearchLoading(false);
      }
    }
  }, [existingSearch, searchBy, loanTypeId, registerDay, resetExistingLoanEntryFields, checkAadharStatus, t]);

  useEffect(() => {
    if (customerType !== 'Existing') return;
    if (skipNextExistingSearchRef.current) {
      skipNextExistingSearchRef.current = false;
      return;
    }
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    const q = existingSearch.trim();
    if (!q) {
      searchRequestIdRef.current += 1;
      setSearchLoading(false);
      setSearchResult(null);
      setSearchError(null);
      return;
    }
    setSearchLoading(true);
    searchDebounceRef.current = setTimeout(() => runCustomerSearch(q), DEBOUNCE_MS_DEFAULT);
    return () => { if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current); };
  }, [customerType, existingSearch, searchBy, loanTypeId, registerDay, runCustomerSearch]);

  const searchResults = useMemo(
    () => (Array.isArray(searchResult) ? searchResult : searchResult ? [searchResult] : []),
    [searchResult],
  );
  const selectedExistingCustomer = useMemo(() => {
    if (!searchResults.length) return null;
    if (searchedCustomerId != null) {
      return searchResults.find((item) => String(item?.id) === String(searchedCustomerId)) ?? null;
    }
    return searchResults.length === 1 ? searchResults[0] : null;
  }, [searchResults, searchedCustomerId]);
  const selectedCustomerHasOpenLoans = Array.isArray(selectedExistingCustomer?.open_loans) && selectedExistingCustomer.open_loans.length > 0;
  const canSubmitLoanForExisting = !!selectedExistingCustomer && !selectedCustomerHasOpenLoans;

  // console.log('canSubmitLoanForExisting', hasOpenLoans);
  // Period unit for Loan Period label (e.g. "days", "weeks", "months") from selected loan type
  const selectedLoanTypeLabel = loanTypeOptions.find((o) => o.value === loanTypeId)?.label ?? '';
  const periodUnit = (() => {
    const lower = String(selectedLoanTypeLabel).toLowerCase();
    if (lower === 'daily') return t('loan.days') || 'days';
    if (lower === 'weekly') return t('loan.weeks') || 'weeks';
    if (lower === 'monthly') return t('loan.months') || 'months';
    return t('loan.months') || 'months';
  })();
  const isWeeklyLoanType = String(selectedLoanTypeLabel).toLowerCase() === 'weekly';
  const loanTypeParam = loanTypeId ? String(loanTypeId) : '';

  navContextRef.current = {
    customerType,
    isWeeklyLoanType,
    isLoanPeriodDisabled,
    showExistingLoanForm,
    loanTypeId,
    loanPeriod,
    registerDay,
    customerPhone,
    additionalNumber,
    customerName,
    customerAddress,
    cityId,
    loanAmount,
    aathayamAmount,
    magimaiAmount,
    aadharImage,
    customerPhoto,
    addressProof,
    existingSearch,
  };

  useEffect(() => {
    if (!aadharCheckLoading && errors.aadharImage === t('common.loading')) {
      setErrors((prev) => ({ ...prev, aadharImage: null }));
    }
  }, [aadharCheckLoading, errors.aadharImage, t]);

  useEffect(() => {
    if (!isWeeklyLoanType) {
      setRegisterDay('');
      setErrors((prev) => (prev.registerDay ? { ...prev, registerDay: null } : prev));
      return;
    }
    if (restoredRegisterDayRef.current) {
      restoredRegisterDayRef.current = false;
      return;
    }
    setRegisterDay(getRegisterDayNameFromDate());
  }, [isWeeklyLoanType, serverRegisterDay]);

  // Handle 10-digit Indian mobile number input (digits only, starts with 6-9)
  const createMobileChangeHandler = ({
    currentValue,
    setter,
    errorKey,
    nextStep,
    autoAdvancedRef,
  }) => (text) => {
    const numericValue = String(text || '').replace(/[^0-9]/g, '');

    if (numericValue.length > 0) {
      const firstDigit = parseInt(numericValue[0], 10);
      if (firstDigit <= 5) {
        return;
      }
    }

    if (numericValue.length > 10) {
      return;
    }

    const previousLength = String(currentValue || '').replace(/[^0-9]/g, '').length;
    setter(numericValue);
    if (errors[errorKey]) {
      setErrors((prev) => ({ ...prev, [errorKey]: null }));
    }

    const isValidCompletePhone = /^[6-9]\d{9}$/.test(numericValue);
    if (isValidCompletePhone && previousLength < 10 && !autoAdvancedRef.current) {
      autoAdvancedRef.current = true;
      goToNextFrom(nextStep);
      return;
    }

    if (numericValue.length < 10) {
      autoAdvancedRef.current = false;
    }
  };

  const handlePhoneChange = createMobileChangeHandler({
          currentValue: customerPhone,
          setter: setCustomerPhone,
          errorKey: 'customerPhone',
          nextStep: 'phone',
          autoAdvancedRef: phoneAutoAdvancedRef,
        });

        const handleAdditionalNumberChange = createMobileChangeHandler({
          currentValue: additionalNumber,
          setter: setAdditionalNumber,
          errorKey: 'additionalNumber',
          nextStep: 'additionalNumber',
          autoAdvancedRef: additionalNumberAutoAdvancedRef,
        });

        const bindStep = (step) => (node) => {
          if (node) stepNodeRefs.current[step] = node;
        };

        const recordStepY = (step) => (event) => {
          stepYRef.current[step] = event.nativeEvent.layout.y;
        };

        const scrollToStep = (step) => {
          const y = stepYRef.current[step];
          if (y == null) return;
          const scroller = scrollViewRef.current;
          if (typeof scroller?.scrollTo !== 'function') return;
          scroller.scrollTo({ y: Math.max(0, y - 24), animated: true });
        };

        const revealFocusedInput = (inputRef, step) => {
          setTimeout(() => {
            try {
              const kasv = kasvRef.current;
              if (inputRef?.current && typeof kasv?.scrollToFocusedInput === 'function') {
                kasv.scrollToFocusedInput(inputRef.current, 170, 56);
                return;
              }
            } catch {
              /* KeyboardAwareScrollView / New Architecture may reject native handles */
            }
            scrollToStep(step);
          }, 280);
        };

        const focusInput = (inputRef, step) => {
          setTimeout(() => {
            inputRef.current?.focus();
            revealFocusedInput(inputRef, step);
          }, 40);
        };

        const handleFieldFocus = (step, inputRef) => () => {
          if (!ensureCheckedInForInteraction()) return;
          revealFocusedInput(inputRef, step);
        };

        const getFormSteps = () => {
          const ctx = navContextRef.current;
          if (ctx.customerType === 'Existing') {
            const steps = ['loanType'];
            if (ctx.isWeeklyLoanType) steps.push('registerDay');
            steps.push('search');
            if (ctx.showExistingLoanForm) {
              steps.push('phone', 'additionalNumber', 'loanAmount', 'aathayam', 'magimai');
            }
            return steps;
          }
          const steps = ['loanType', 'loanPeriod'];
          if (ctx.isWeeklyLoanType) steps.push('registerDay');
          steps.push('phone', 'additionalNumber', 'name', 'address', 'city', 'loanAmount', 'aathayam', 'magimai');
          return steps;
        };

        const goToStep = (step) => {
          const ctx = navContextRef.current;
          if (step !== 'loanType' && step !== 'registerDay' && step !== 'city') {
            scrollToStep(step);
          }

          switch (step) {
            case 'loanType': {
              if (ctx.loanTypeId) {
                goToNextFrom('loanType');
                return;
              }
              Keyboard.dismiss();
              navOpenedRef.current = 'loanType';
              setLoanTypePickerOpen(true);
              return;
            }
            case 'loanPeriod': {
              if (ctx.isLoanPeriodDisabled) {
                goToNextFrom('loanPeriod');
                return;
              }
              focusInput(loanPeriodRef, 'loanPeriod');
              return;
            }
            case 'registerDay': {
              goToNextFrom('registerDay');
              return;
            }
            case 'phone':
              focusInput(phoneRef, 'phone');
              return;
            case 'additionalNumber':
              focusInput(additionalNumberRef, 'additionalNumber');
              return;
            case 'name':
              focusInput(nameRef, 'name');
              return;
            case 'address':
              focusInput(addressRef, 'address');
              return;
            case 'city': {
              if (ctx.cityId) {
                goToNextFrom('city');
                return;
              }
              Keyboard.dismiss();
              navOpenedRef.current = 'city';
              setCityPickerVisible(true);
              return;
            }
            case 'loanAmount':
              focusInput(loanAmountRef, 'loanAmount');
              return;
            case 'aathayam':
              focusInput(aathayamRef, 'aathayam');
              return;
            case 'magimai':
              focusInput(magimaiRef, 'magimai');
              return;
            case 'search':
              focusInput(existingSearchRef, 'search');
              return;
            default:
              return;
          }
        };

        const goToNextFrom = (step) => {
          const steps = getFormSteps();
          const index = steps.indexOf(step);
          if (index < 0) return;
          if (index >= steps.length - 1) {
            Keyboard.dismiss();
            return;
          }
          goToStep(steps[index + 1]);
        };

        const continueIfOpenedByNav = (step) => {
          if (navOpenedRef.current !== step) return;
          navOpenedRef.current = null;
          setTimeout(() => goToNextFrom(step), 300);
        };

        const handleLoanTypeSelect = (value) => {
          setLoanTypeId(value);
          const matched = findLoanTypeOption(loanTypeOptionsRef.current, value);
          if (matched?.loanPeriod) {
            setLoanPeriod(matched.loanPeriod);
            setIsLoanPeriodDisabled(true);
          } else {
            setLoanPeriod('');
            setIsLoanPeriodDisabled(false);
          }
          setErrors((prev) => ({
            ...prev,
            ...(prev.loanTypeId ? { loanTypeId: null } : {}),
            ...(matched?.loanPeriod && prev.loanPeriod ? { loanPeriod: null } : {}),
          }));
          continueIfOpenedByNav('loanType');
        };

        const validateIndianMobile = (raw, { required = false } = {}) => {
          const cleaned = String(raw || '').trim();
          if (!cleaned) {
            return required ? t('customer.phoneRequired') : null;
          }
          if (!/^\d{10}$/.test(cleaned)) {
            return t('customer.phoneInvalid');
          }
          if (!/^[6-9]/.test(cleaned)) {
            return t('customer.phoneInvalidStart');
          }
          return null;
        };

        const validatePhoneFields = (newErrors) => {
          const phoneError = validateIndianMobile(customerPhone, { required: true });
          if (phoneError) {
            newErrors.customerPhone = phoneError;
          }

          const cleanAdditional = String(additionalNumber || '').trim();
          const additionalError = validateIndianMobile(cleanAdditional, { required: false });
          if (additionalError) {
            newErrors.additionalNumber = additionalError;
          } else if (cleanAdditional && cleanAdditional === String(customerPhone || '').trim()) {
            newErrors.additionalNumber = t('customer.additionalNumberSameAsPhone');
          }
        };

        // Validation (New customer only)
        const validateNewForm = () => {
          const newErrors = {};
          validatePhoneFields(newErrors);
          if (!customerName.trim()) newErrors.customerName = t('customer.nameRequired');
            if (!customerAddress.trim()) newErrors.customerAddress = t('customer.addressRequired');
            if (!cityId) newErrors.cityId = t('customer.cityRequired');
            if (!loanAmount.trim() || parseFloat(loanAmount) <= 0) {
              newErrors.loanAmount = t('customer.loanAmountRequired');
            }
            const parseNonNegativeAmount = (raw) => {
              const s = String(raw ?? '').trim();
              if (s === '') return { ok: false, reason: 'empty' };
              const n = parseFloat(s);
              if (Number.isNaN(n) || n < 0) return { ok: false, reason: 'invalid' };
              return { ok: true, value: n };
            };
            if (!String(aathayamAmount ?? '').trim()) {
              newErrors.aathayamAmount = t('customer.aathayamRequired');
            } else {
              const aathayamParsed = parseNonNegativeAmount(aathayamAmount);
              if (!aathayamParsed.ok && aathayamParsed.reason === 'invalid') {
                newErrors.aathayamAmount = t('customer.amountInvalidNonNegative');
              } else if (exceedsAmountLimit(aathayamAmount, loanAmount)) {
                newErrors.aathayamAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
              }
            }
            if (!String(magimaiAmount ?? '').trim()) {
              newErrors.magimaiAmount = t('customer.magimaiRequired');
            } else {
              const magimaiParsed = parseNonNegativeAmount(magimaiAmount);
              if (!magimaiParsed.ok && magimaiParsed.reason === 'invalid') {
                newErrors.magimaiAmount = t('customer.amountInvalidNonNegative');
              } else if (exceedsAmountLimit(magimaiAmount, loanAmount)) {
                newErrors.magimaiAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
              }
            }
            if (!loanTypeId) newErrors.loanTypeId = t('customer.loanTypeRequired');
            if (isWeeklyLoanType && !registerDay) {
              newErrors.registerDay = t('customer.registerDayRequired');
            }
            if (!loanPeriod.trim() || parseInt(loanPeriod) <= 0) {
              newErrors.loanPeriod = t('customer.loanPeriodRequired');
            }
            if (!aadharImage) newErrors.aadharImage = t('customer.imageRequired');
            if (!customerPhoto) newErrors.customerPhoto = t('customer.imageRequired');
            if (!addressProof) newErrors.addressProof = t('customer.imageRequired');

            setErrors(newErrors);
            const isValid = Object.keys(newErrors).length === 0;
            if (!isValid) {
              dismissKeyboard();
              showError(t('common.error'), t('upfrontCash.fillAllRequiredFields'));
            }
            return isValid;
          };

          const validateExistingCustomer = () => {
            if (!selectedExistingCustomer) {
              showError(t('common.error'), t('customer.noCustomerFound'));
              return false;
            }
            if (selectedCustomerHasOpenLoans) {
              showError(t('common.error'), t('customer.customerHasOpenLoans'));
              return false;
            }
            return true;
          };

          const handleLoanAmountChange = (text) => {
            const digitsOnly = String(text ?? '').replace(/[^0-9]/g, '');
            setLoanAmount(digitsOnly);
            setErrors((prev) => {
              let changed = false;
              const next = { ...prev };
              if (prev.loanAmount && parseFloat(digitsOnly) > 0) {
                next.loanAmount = null;
                changed = true;
              }
              if (
                prev.aathayamAmount &&
                String(aathayamAmount ?? '').trim() !== '' &&
                !exceedsAmountLimit(aathayamAmount, digitsOnly)
              ) {
                next.aathayamAmount = null;
                changed = true;
              }
              if (
                prev.magimaiAmount &&
                String(magimaiAmount ?? '').trim() !== '' &&
                !exceedsAmountLimit(magimaiAmount, digitsOnly)
              ) {
                next.magimaiAmount = null;
                changed = true;
              }
              return changed ? next : prev;
            });
          };

          const handleFeeAmountChange = (setter, errorKey) => (text) => {
            const digitsOnly = String(text ?? '').replace(/[^0-9]/g, '');
            const { value, exceeded, limit } = clampAmountAgainstLimit(digitsOnly, loanAmount);
            setter(value);
            setErrors((prev) => ({
              ...prev,
              [errorKey]: exceeded ? t('validation.amountExceed', { max: formatCurrency(limit) }) : null,
            }));
          };

          const validateExistingLoanForm = () => {
            const newErrors = {};
            validatePhoneFields(newErrors);
            if (!loanAmount.trim() || parseFloat(loanAmount) <= 0) newErrors.loanAmount = t('customer.loanAmountRequired');
            if (!String(magimaiAmount ?? '').trim()) {
              newErrors.magimaiAmount = t('customer.magimaiRequired');
            } else if (Number.isNaN(parseFloat(magimaiAmount)) || parseFloat(magimaiAmount) < 0) {
              newErrors.magimaiAmount = t('customer.amountInvalidNonNegative');
            } else if (exceedsAmountLimit(magimaiAmount, loanAmount)) {
              newErrors.magimaiAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
            }
            if (!String(aathayamAmount ?? '').trim()) {
              newErrors.aathayamAmount = t('customer.aathayamRequired');
            } else if (Number.isNaN(parseFloat(aathayamAmount)) || parseFloat(aathayamAmount) < 0) {
              newErrors.aathayamAmount = t('customer.amountInvalidNonNegative');
            } else if (exceedsAmountLimit(aathayamAmount, loanAmount)) {
              newErrors.aathayamAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
            }
            if (!loanTypeId) newErrors.loanTypeId = t('customer.loanTypeRequired');
            if (isWeeklyLoanType && !registerDay) {
              newErrors.registerDay = t('customer.registerDayRequired');
            }
            if (!loanPeriod.trim() || parseInt(loanPeriod, 10) <= 0) newErrors.loanPeriod = t('customer.loanPeriodRequired');
            // if (!aadharImage) newErrors.aadharImage = t('customer.imageRequired');
            // Optional on Existing Customer Loan screen: do not block submit when Aadhar is missing or check fails.
            if (aadharCheckLoading) {
              newErrors.aadharImage = t('common.loading');
            }
            if (!customerPhoto) newErrors.customerPhoto = t('customer.imageRequired');
            if (!addressProof) newErrors.addressProof = t('customer.imageRequired');
            setErrors(newErrors);
            const isValid = Object.keys(newErrors).length === 0;
            if (!isValid) {
              dismissKeyboard();
              showError(t('common.error'), t('upfrontCash.fillAllRequiredFields'));
            }
            return isValid;
          };

          // Location capture - returns coords so formData uses them (setState is async)
          const captureLocation = async () => {
            setIsCapturingLocation(true);
            try {
              let { status } = await Location.requestForegroundPermissionsAsync();
              if (status !== 'granted') {
                throw new Error('Location permission denied');
              }
              let locationData = await Location.getCurrentPositionAsync({
                accuracy: Location.Accuracy.High,
              });
              const lat = locationData.coords.latitude.toString();
              const lng = locationData.coords.longitude.toString();
              setAddressLatitude(lat);
              setAddressLongitude(lng);
              return { latitude: lat, longitude: lng };
            } catch (error) {
              showError(t('common.error'), getApiErrorMessage(error, t('customer.locationRequired')));
              throw error;
            } finally {
              setIsCapturingLocation(false);
            }
          };

          // Image handlers
          const handleImagePick = async (type, source) => {
            if (!ensureCheckedInForInteraction()) return;
            dismissKeyboard();
            pickingImageRef.current = true;
            setPickingImageType(type);
            try {
              await savePendingCameraDraft({
                screen: 'CustomerWithLoan',
                imageField: type,
                draft: {
                  customerType,
                  loanTypeId,
                  loanPeriod,
                  registerDay,
                  customerPhone,
                  additionalNumber,
                  customerName,
                  customerAddress,
                  cityId,
                  loanAmount,
                  aathayamAmount,
                  magimaiAmount,
                  aadharImage,
                  customerPhoto,
                  addressProof,
                  existingSearch,
                  searchResult,
                  searchedCustomerId,
                  showExistingLoanForm,
                  existingListExpanded,
                },
              });
              if (source === 'camera') {
                const permissionResult = await ImagePicker.requestCameraPermissionsAsync();
                if (!permissionResult.granted) {
                  showError(t('common.error'), t('customer.imageRequired'));
                  return;
                }
                const image = await pickFromCamera();
                if (image) {
                  if (type === 'aadhar') {
                    setAadharImage(image);
                    setErrors((prev) => (prev.aadharImage ? { ...prev, aadharImage: null } : prev));
                  } else if (type === 'customer') {
                    setCustomerPhoto(image);
                    setErrors((prev) => (prev.customerPhoto ? { ...prev, customerPhoto: null } : prev));
                  } else if (type === 'address') {
                    setAddressProof(image);
                    setErrors((prev) => (prev.addressProof ? { ...prev, addressProof: null } : prev));
                  }
                  const navStep = type === 'aadhar' ? 'aadhar' : type === 'customer' ? 'customerPhoto' : 'addressProof';
                  continueIfOpenedByNav(navStep);
                } else if (navOpenedRef.current === (type === 'aadhar' ? 'aadhar' : type === 'customer' ? 'customerPhoto' : 'addressProof')) {
                  navOpenedRef.current = null;
                }
              } else {
                const permissionResult = await ImagePicker.requestMediaLibraryPermissionsAsync();
                if (!permissionResult.granted) {
                  showError(t('common.error'), t('customer.imageRequired'));
                  return;
                }
                const image = await pickFromLibrary();
                if (image) {
                  if (type === 'aadhar') {
                    setAadharImage(image);
                    setErrors((prev) => (prev.aadharImage ? { ...prev, aadharImage: null } : prev));
                  } else if (type === 'customer') {
                    setCustomerPhoto(image);
                    setErrors((prev) => (prev.customerPhoto ? { ...prev, customerPhoto: null } : prev));
                  } else if (type === 'address') {
                    setAddressProof(image);
                    setErrors((prev) => (prev.addressProof ? { ...prev, addressProof: null } : prev));
                  }
                }
              }
            } catch (error) {
              showError(t('common.error'), getApiErrorMessage(error, t('customer.imageRequired')));
            } finally {
              void clearPendingCameraDraft();
              pickingImageRef.current = false;
              setPickingImageType(null);
              dismissKeyboard();
            }
          };

          // Form submission
          const handleSubmit = async () => {
            if (!guardAttendanceGatedEntry(t)) return;
            dismissKeyboard();
            if (customerType === 'New') {
              if (!validateNewForm()) return;
            } else {
              if (!validateExistingCustomer()) return;
              if (!showExistingLoanForm) {
                showError(t('common.error'), t('customer.fillRequiredFields') || 'Please open the form and fill required fields.');
                return;
              }
              if (!validateExistingLoanForm()) return;
            }

            const isExisting = customerType === 'Existing';
            setLoading(true);
            try {
              // Get branch_id and line_id from storage (keys match login: branchId, lineId)
              const storedBranchId = await AsyncStorage.getItem('branchId');
              const storedLineId = await AsyncStorage.getItem('lineId');

              if (!storedBranchId || !storedLineId) {
                showError(t('common.error'), t('errors.unauthorized'));
                setLoading(false);
                return;
              }

              // Capture location and use returned coords (state may not update in time)
              let coords;
              try {
                coords = await captureLocation();
              } catch {
                setLoading(false);
                return;
              }
              const lat = String(coords?.latitude ?? '12.9716');
              const lng = String(coords?.longitude ?? '77.5946');

              const aathayamNum = String(aathayamAmount ?? '').trim() === '' ? 0 : Number(aathayamAmount) || 0;
              const magimaiNum = String(magimaiAmount ?? '').trim() === '' ? 0 : Number(magimaiAmount) || 0;

              if (customerType === 'Existing') {
                const customerId = selectedExistingCustomer?.id ?? searchedCustomerId;
                if (!customerId) {
                  showError(t('common.error'), t('customer.noCustomerFound'));
                  setLoading(false);
                  return;
                }

                const cleanCustomerPhone = String(customerPhone || '').trim();
                const cleanAdditionalNumber = String(additionalNumber || '').trim();
                const formData = new FormData();
                formData.append('customer_phone', cleanCustomerPhone);
                if (cleanAdditionalNumber) {
                  formData.append('additional_customer_phone', cleanAdditionalNumber);
                }
                formData.append('loan_amount', String(Number(loanAmount) || 0));
                formData.append('loan_period', String(Number(loanPeriod) || 0));
                formData.append('loantype_id', String(Number(loanTypeId) || 0));
                if (loanTypeParam) formData.append('loan_type', loanTypeParam);
                formData.append('processing_fees', String(magimaiNum));
                formData.append('intrest_amount', String(aathayamNum));
                if (isWeeklyLoanType && registerDay) {
                  formData.append('register_day', String(registerDay));
                  // formData.append('register_day', String(2));

                }

                // const aadharPart = buildImageFilePart(aadharImage, 'aadhar_image.jpg');
                // if (aadharPart) formData.append('aadhar_image', aadharPart);
                let aadharPart = null;
                if (aadharPresent === false && aadharImage) {
                  aadharPart = buildImageFilePart(aadharImage, 'aadhar_image.jpg');
                  if (aadharPart) formData.append('aadhar_image', aadharPart);
                }
                const photoPart = buildImageFilePart(customerPhoto, 'customer_photo.jpg');
                if (photoPart) formData.append('customer_photo', photoPart);
                const addressPart = buildImageFilePart(addressProof, 'address_proof.jpg');
                if (addressPart) formData.append('address_proof', addressPart);

                console.log('📤 Existing customer loan request payload', {
                  endpoint: `/loan/existing-customer/${customerId}`,
                  fields: {
                    customer_phone: cleanCustomerPhone,
                    additional_customer_phone: cleanAdditionalNumber || null,
                    loan_amount: String(Number(loanAmount) || 0),
                    loan_period: String(Number(loanPeriod) || 0),
                    loantype_id: String(Number(loanTypeId) || 0),
                    loan_type: loanTypeParam || null,
                    processing_fees: String(magimaiNum),
                    intrest_amount: String(aathayamNum),
                    register_day: isWeeklyLoanType && registerDay ? String(registerDay) : null,
                  },
                  files: {
                    aadhar_image: aadharPart?.name || null,
                    customer_photo: photoPart?.name || null,
                    address_proof: addressPart?.name || null,
                  },
                });

                const data = await apiServices.loan.createExistingCustomerLoan(customerId, formData);
                const success = data?.success !== false && (data?.status !== 400 && data?.status !== 500);
                const message = data?.message || 'Loan request created successfully!';
                if (success) {
                  showSuccess(t('common.success'), message, [{ text: 'OK', onPress: () => safeGoBack(navigation) }]);
                } else {
                  showErrorWithRetry(
                    t('common.error'),
                    message || t('errors.somethingWentWrong'),
                    handleSubmit,
                  );
                }
                return;
              }

              // New customer flow (POST /customer/with-loan)
              const cleanAdditionalNumber = String(additionalNumber || '').trim();
              const formData = new FormData();
              formData.append('customer_type', 'new');
              formData.append('customer_name', String(customerName));
              formData.append('customer_phone', String(customerPhone));
              if (cleanAdditionalNumber) {
                formData.append('additional_customer_phone', cleanAdditionalNumber);
              }
              formData.append('customer_address', String(customerAddress));
              formData.append('city_id', String(cityId || ''));
              formData.append('loan_amount', String(Number(loanAmount) || 0));
              formData.append('loan_period', String(Number(loanPeriod) || 12));
              formData.append('loantype_id', String(Number(loanTypeId) || 1));
              if (loanTypeParam) formData.append('loan_type', loanTypeParam);
              formData.append('processing_fees', String(magimaiNum));
              formData.append('intrest_amount', String(aathayamNum));
              formData.append('address_latitude', lat);
              formData.append('address_longitude', lng);
              if (isWeeklyLoanType && registerDay) {
                formData.append('register_day', String(registerDay));
              }

              const aadharPart = buildImageFilePart(aadharImage, 'aadhar_image.jpg');
              if (aadharPart) formData.append('aadhar_image', aadharPart);
              const photoPart = buildImageFilePart(customerPhoto, 'customer_photo.jpg');
              if (photoPart) formData.append('customer_photo', photoPart);
              const addressPart = buildImageFilePart(addressProof, 'address_proof.jpg');
              if (addressPart) formData.append('address_proof', addressPart);

              console.log('📤 CustomerWithLoan POST payload', JSON.stringify({
                endpoint: '/api/v1/customer/with-loan',
                fields: {
                  customer_type: isExisting ? 'existing' : 'new',
                  customer_id: isExisting ? (selectedExistingCustomer?.customer_id ?? selectedExistingCustomer?.id ?? selectedExistingCustomer?.customer_no ?? null) : null,
                  customer_name: String(isExisting ? (selectedExistingCustomer?.customer_name ?? '') : customerName),
                  customer_phone: String(isExisting ? (selectedExistingCustomer?.customer_phone ?? existingSearch ?? '') : customerPhone),
                  additional_customer_phone: !isExisting && cleanAdditionalNumber ? cleanAdditionalNumber : null,
                  customer_address: String(isExisting ? (selectedExistingCustomer?.customer_address ?? '') : customerAddress),
                  city_id: cityId || null,
                  loan_amount: String(Number(loanAmount) || 0),
                  loan_period: String(Number(loanPeriod) || 12),
                  loantype_id: String(Number(loanTypeId) || 1),
                  loan_type: loanTypeParam || null,
                  processing_fees: String(magimaiNum),
                  intrest_amount: String(aathayamNum),
                  address_latitude: lat,
                  address_longitude: lng,
                  register_day: isWeeklyLoanType && registerDay ? String(registerDay) : null,
                  branch_id: storedBranchId,
                  line_id: storedLineId,
                },
                mapping: {
                  aathayamAmount_Aathayam: aathayamAmount,
                  magimaiAmount_Magimai: magimaiAmount,
                  processing_fees_from_aathayamNum: String(aathayamNum),
                  intrest_amount_from_magimaiNum: String(magimaiNum),
                },
                files: {
                  aadhar_image: !isExisting ? aadharPart?.name || null : null,
                  customer_photo: !isExisting ? photoPart?.name || null : null,
                  address_proof: !isExisting ? addressPart?.name || null : null,
                },
                note: 'branch_id & line_id also re-appended in apiServices from AsyncStorage as strings.',
              }, null, 2));

              const response = await apiServices.customer.createCustomerWithLoan(formData);
              const success = response?.success !== false && (response?.status !== 400 && response?.status !== 500);
              const message = response?.message || 'Customer and loan created successfully!';

              if (success) {
                showSuccess(t('common.success'), message || t('success.customerCreated'), [
                  { text: 'OK', onPress: () => safeGoBack(navigation) },
                ]);
              } else {
                showErrorWithRetry(
                  t('common.error'),
                  response?.message ||
                  response?.error ||
                  t('errors.somethingWentWrong'),
                  handleSubmit,
                );
              }
            } catch (error) {
              showErrorWithRetry(
                t('common.error'),
                getApiErrorMessage(error, t('errors.somethingWentWrong')),
                handleSubmit,
              );
            } finally {
              setLoading(false);
            }
          };

          const renderImageSection = (title, image, imageType, errorKey, required = false) => {
            const isPicking = pickingImageType === imageType;
            return (
              <View style={styles.imageSection}>
                <Text style={styles.imageLabel}>
                  {title}
                  {required ? <Text style={styles.imageLabelRequired}> *</Text> : null}
                </Text>
                {image ? (
                  <View style={styles.imagePreview}>
                    <TouchableOpacity activeOpacity={0.85} onPress={() => !isPicking && setPreviewImage({ uri: image.uri, title })} disabled={isPicking}>
                      <Image source={{ uri: image.uri }} resizeMethod="resize" style={styles.image} />
                      <View style={styles.previewHint}>
                        <Ionicons name="expand-outline" size={12} color={COLORS.white} />
                        <Text style={styles.previewHintText}>Preview</Text>
                      </View>
                    </TouchableOpacity>
                    {!isPicking && (
                      <TouchableOpacity
                        style={styles.removeImageButton}
                        onPress={() => {
                          switch (imageType) {
                            case 'aadhar':
                              setAadharImage(null);
                              break;
                            case 'customer':
                              setCustomerPhoto(null);
                              break;
                            case 'address':
                              setAddressProof(null);
                              break;
                          }
                        }}
                      >
                        <Ionicons name="close-circle" size={24} color={COLORS.white} />
                      </TouchableOpacity>
                    )}
                    {isPicking ? <ImageProcessingLoader message={t('common.processingImage')} /> : null}
                  </View>
                ) : (
                  <View style={styles.imageOptionsWrap}>
                    {!isPicking ? (
                      <View style={styles.imageOptions}>
                        <TouchableOpacity
                          style={styles.imageOptionButton}
                          onPress={() => {
                            dismissKeyboard();
                            handleImagePick(imageType, 'camera');
                          }}
                        >
                          <Ionicons name="camera" size={30} color={COLORS.primary} />
                          <Text style={styles.imageOptionText}>{t('customer.takePhoto')}</Text>
                        </TouchableOpacity>
                        {/* <TouchableOpacity
                  style={styles.imageOptionButton}
                  onPress={() => {
                    dismissKeyboard();
                    handleImagePick(imageType, 'gallery');
                  }}
                >
                  <Ionicons name="image-outline" size={30} color={COLORS.primary} />
                  <Text style={styles.imageOptionText}>{t('customer.chooseFromLibrary')}</Text>
                </TouchableOpacity> */}
                      </View>
                    ) : null}
                    {isPicking ? <ImageProcessingLoader message={t('common.processingImage')} /> : null}
                  </View>
                )}
                {errors[errorKey] && (
                  <Text style={styles.errorText}>{errors[errorKey]}</Text>
                )}
              </View>
            );
          };

          const renderPhoneFields = () => (
            <>
              <View ref={bindStep('phone')} onLayout={recordStepY('phone')}>
                <Input
                  ref={phoneRef}
                  label={t('customer.customerPhone')}
                  value={customerPhone}
                  onChangeText={handlePhoneChange}
                  onFocus={handleFieldFocus('phone', phoneRef)}
                  placeholder={language === 'en' ? '10 digit mobile number' : '10 இலக்க மொபைல் எண்ணை'}
                  placeholderTextColor={COLORS.text.tertiary}
                  keyboardType="number-pad"
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={10}
                  error={errors.customerPhone}
                  required
                  returnKeyType="next"
                  blurOnSubmit={false}
                  submitBehavior="submit"
                  onSubmitEditing={() => goToNextFrom('phone')}
                />
              </View>

              <View ref={bindStep('additionalNumber')} onLayout={recordStepY('additionalNumber')}>
                <Input
                  ref={additionalNumberRef}
                  label={t('customer.additionalNumber')}
                  value={additionalNumber}
                  onChangeText={handleAdditionalNumberChange}
                  onFocus={handleFieldFocus('additionalNumber', additionalNumberRef)}
                  placeholder={language === 'en' ? '10 digit mobile number (optional)' : '10 இலக்க கூடுதல் எண் (விருப்பத்தேர்வு)'}
                  placeholderTextColor={COLORS.text.tertiary}
                  keyboardType="number-pad"
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={10}
                  error={errors.additionalNumber}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  submitBehavior="submit"
                  onSubmitEditing={() => goToNextFrom('additionalNumber')}
                />
              </View>
            </>
          );

          return (
            <SafeAreaView style={styles.container} edges={['left', 'right']}>
              <StatusBar style="light" backgroundColor={COLORS.statusBar} />

              <Header
                title={t('customer.createCustomerWithLoan')}
                showBackButton={true}
                onBackPress={() => safeGoBack(navigation)}
              />

              {/* New / Existing radio */}
              <View style={styles.radioRow}>
                <TouchableOpacity
                  style={[styles.radioOption, customerType === 'New' && styles.radioOptionActive]}
                  onPress={() => {
                    setCustomerType('New');
                    setSearchResult(null);
                    setSearchError(null);
                    setExistingSearch('');
                    setShowExistingLoanForm(false);
                  }}
                >
                  <View style={[styles.radioCircle, customerType === 'New' && styles.radioCircleActive]}>
                    {customerType === 'New' && <View style={styles.radioCircleInner} />}
                  </View>
                  <Text style={[styles.radioLabel, customerType === 'New' && styles.radioLabelActive]}>{t('customer.newCustomer')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.radioOption, customerType === 'Existing' && styles.radioOptionActive]}
                  onPress={() => {
                    setCustomerType('Existing');
                    setErrors({});
                    setShowExistingLoanForm(false);
                    setExistingListExpanded(true);
                    setLoanAmount('');
                    setAathayamAmount('');
                    setMagimaiAmount('');
                    setCustomerPhoto(null);
                    setAddressProof(null);
                    setAadharImage(null);
                    setRegisterDay('');
                    setLoanTypeId('');
                    setLoanPeriod('');
                  }}
                >
                  <View style={[styles.radioCircle, customerType === 'Existing' && styles.radioCircleActive]}>
                    {customerType === 'Existing' && <View style={styles.radioCircleInner} />}
                  </View>
                  <Text style={[styles.radioLabel, customerType === 'Existing' && styles.radioLabelActive]}>{t('customer.existingCustomer')}</Text>
                </TouchableOpacity>
              </View>

              <KeyboardAwareScrollView
                ref={kasvRef}
                innerRef={(ref) => {
                  scrollViewRef.current = ref;
                }}
                style={styles.scrollView}
                contentContainerStyle={[
                  styles.scrollContent,
                  { paddingBottom: 32 + (keyboardHeight > 0 ? keyboardHeight + 88 : 180) },
                ]}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="none"
                enableOnAndroid
                enableAutomaticScroll
                extraHeight={Platform.OS === 'android' ? 180 : 140}
                extraScrollHeight={Platform.OS === 'android' ? 80 : 60}
                keyboardOpeningTime={0}
              >
                {customerType === 'New' && (
                  <>
                    <View ref={bindStep('loanType')} onLayout={recordStepY('loanType')}>
                      <FormPicker
                        label={t('customer.loanType')}
                        value={loanTypeId}
                        onValueChange={handleLoanTypeSelect}
                        items={loanTypeOptions}
                        placeholder={loanTypesLoading ? t('customer.loadingLoanTypes') || 'Loading...' : (language === 'en' ? 'Select loan type' : 'கடன் வகையை தேர்ந்தெடுக்கவும்')}
                        error={errors.loanTypeId}
                        onOpen={ensureCheckedInForInteraction}
                        visible={loanTypePickerOpen}
                        onVisibleChange={(open) => {
                          setLoanTypePickerOpen(open);
                          if (!open && navOpenedRef.current === 'loanType' && !navContextRef.current.loanTypeId) {
                            navOpenedRef.current = null;
                          }
                        }}
                        required
                      />
                    </View>

                    <View ref={bindStep('loanPeriod')} onLayout={recordStepY('loanPeriod')}>
                      <Input
                        ref={loanPeriodRef}
                        label={`${t('customer.loanPeriod')} (${periodUnit})`}
                        value={loanPeriod}
                        onChangeText={(text) => {
                          setLoanPeriod(text);
                          if (errors.loanPeriod && parseInt(text, 10) > 0) {
                            setErrors((prev) => ({ ...prev, loanPeriod: null }));
                          }
                        }}
                        onFocus={handleFieldFocus('loanPeriod', loanPeriodRef)}
                        placeholder={language === 'en' ? 'Enter period' : 'காலத்தை உள்ளிடவும்'}
                        placeholderTextColor={COLORS.text.tertiary}
                        keyboardType="numeric"
                        error={errors.loanPeriod}
                        disabled={isLoanPeriodDisabled}
                        required
                        returnKeyType="next"
                        blurOnSubmit={false}
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('loanPeriod')}
                      />
                    </View>

                    {isWeeklyLoanType && (
                      <View ref={bindStep('registerDay')} onLayout={recordStepY('registerDay')}>
                        <FormPicker
                          label={t('customer.registerDay')}
                          value={registerDay}
                          onValueChange={(value) => {
                            setRegisterDay(value);
                            if (errors.registerDay && value) {
                              setErrors((prev) => ({ ...prev, registerDay: null }));
                            }
                            continueIfOpenedByNav('registerDay');
                          }}
                          items={loanDayOptions}
                          placeholder={t('customer.selectRegisterDay')}
                          error={errors.registerDay}
                          editable={false}
                          required
                        />
                      </View>
                    )}

                    {renderPhoneFields()}

                    <View ref={bindStep('name')} onLayout={recordStepY('name')}>
                      <Input
                        ref={nameRef}
                        label={t('customer.customerName')}
                        value={customerName}
                        onChangeText={(text) => {
                          setCustomerName(text);
                          if (errors.customerName && String(text || '').trim()) {
                            setErrors((prev) => ({ ...prev, customerName: null }));
                          }
                        }}
                        onFocus={handleFieldFocus('name', nameRef)}
                        placeholder={language === 'en' ? 'Full name' : 'முழு பெயர்'}
                        error={errors.customerName}
                        required
                        returnKeyType="next"
                        blurOnSubmit={false}
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('name')}
                      />
                    </View>

                    <View ref={bindStep('address')} onLayout={recordStepY('address')}>
                      <Input
                        ref={addressRef}
                        label={t('customer.customerAddress')}
                        value={customerAddress}
                        onChangeText={(text) => {
                          setCustomerAddress(text);
                          if (errors.customerAddress && String(text || '').trim()) {
                            setErrors((prev) => ({ ...prev, customerAddress: null }));
                          }
                        }}
                        onFocus={handleFieldFocus('address', addressRef)}
                        placeholder={language === 'en' ? 'Full address' : 'முழு முகவரி'}
                        multiline
                        numberOfLines={2}
                        error={errors.customerAddress}
                        required
                        returnKeyType="next"
                        blurOnSubmit
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('address')}
                      />
                    </View>

                    <View ref={bindStep('city')} onLayout={recordStepY('city')}>
                      <FormPicker
                        label={t('customer.city')}
                        value={cityId}
                        onValueChange={(value) => {
                          setCityId(value);
                          if (errors.cityId) setErrors((prev) => ({ ...prev, cityId: null }));
                          continueIfOpenedByNav('city');
                        }}
                        items={cityOptions}
                        placeholder={citiesLoading ? t('customer.loadingCities') : t('customer.selectCity')}
                        searchPlaceholder={t('customer.searchCity')}
                        noResultsText={t('customer.noCitiesFound')}
                        error={errors.cityId}
                        searchable
                        loading={citiesLoading}
                        visible={cityPickerVisible}
                        onVisibleChange={(open) => {
                          setCityPickerVisible(open);
                          if (!open && navOpenedRef.current === 'city' && !navContextRef.current.cityId) {
                            navOpenedRef.current = null;
                          }
                        }}
                        onOpen={ensureCheckedInForInteraction}
                        onAddPress={handleOpenAddCity}
                        required
                      />
                    </View>

                    <View ref={bindStep('loanAmount')} onLayout={recordStepY('loanAmount')}>
                      <Input
                        ref={loanAmountRef}
                        label={t('customer.loanAmount')}
                        value={loanAmount}
                        onChangeText={handleLoanAmountChange}
                        onFocus={handleFieldFocus('loanAmount', loanAmountRef)}
                        placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                        keyboardType="number-pad"
                        error={errors.loanAmount}
                        required
                        returnKeyType="next"
                        blurOnSubmit={false}
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('loanAmount')}
                      />
                    </View>

                    <View ref={bindStep('aathayam')} onLayout={recordStepY('aathayam')}>
                      <Input
                        ref={aathayamRef}
                        label={t('customer.aathayam')}
                        value={aathayamAmount}
                        onChangeText={handleFeeAmountChange(setAathayamAmount, 'aathayamAmount')}
                        onFocus={handleFieldFocus('aathayam', aathayamRef)}
                        placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                        placeholderTextColor={COLORS.text.tertiary}
                        keyboardType="number-pad"
                        error={errors.aathayamAmount}
                        required
                        returnKeyType="next"
                        blurOnSubmit={false}
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('aathayam')}
                      />
                    </View>

                    <View ref={bindStep('magimai')} onLayout={recordStepY('magimai')}>
                      <Input
                        ref={magimaiRef}
                        label={t('customer.magimai')}
                        value={magimaiAmount}
                        onChangeText={handleFeeAmountChange(setMagimaiAmount, 'magimaiAmount')}
                        onFocus={handleFieldFocus('magimai', magimaiRef)}
                        placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                        placeholderTextColor={COLORS.text.tertiary}
                        keyboardType="number-pad"
                        error={errors.magimaiAmount}
                        required
                        returnKeyType="done"
                        blurOnSubmit
                        submitBehavior="submit"
                        onSubmitEditing={() => goToNextFrom('magimai')}
                      />
                    </View>

                    <View onLayout={recordStepY('aadhar')}>
                      {renderImageSection(t('customer.aadharImage'), aadharImage, 'aadhar', 'aadharImage', true)}
                    </View>
                    <View onLayout={recordStepY('customerPhoto')}>
                      {renderImageSection(t('customer.customerPhoto'), customerPhoto, 'customer', 'customerPhoto', true)}
                    </View>
                    <View onLayout={recordStepY('addressProof')}>
                      {renderImageSection(t('customer.addressProof'), addressProof, 'address', 'addressProof', true)}
                    </View>
                  </>
                )}

                {customerType === 'Existing' && (
                  <View style={styles.existingSection}>
                    <View style={styles.existingPickerGrid}>
                      <View style={styles.existingPickerGridItem} ref={bindStep('loanType')} onLayout={recordStepY('loanType')}>


                        <FormPicker
                          label={t('customer.loanType')}
                          value={loanTypeId}
                          onValueChange={handleLoanTypeSelect}
                          items={loanTypeOptions}
                          placeholder={loanTypesLoading ? t('customer.loadingLoanTypes') : t('customer.selectLoanType')}
                          loading={loanTypesLoading}
                          error={errors.loanTypeId}
                          style={styles.existingPickerCompact}
                          onOpen={ensureCheckedInForInteraction}
                          visible={loanTypePickerOpen}
                          onVisibleChange={(open) => {
                            setLoanTypePickerOpen(open);
                            if (!open && navOpenedRef.current === 'loanType' && !navContextRef.current.loanTypeId) {
                              navOpenedRef.current = null;
                            }
                          }}
                          required
                        />
                      </View>
                      {isWeeklyLoanType && (
                        <View style={styles.existingPickerGridItem} ref={bindStep('registerDay')} onLayout={recordStepY('registerDay')}>
                          <FormPicker
                            label={t('customer.registerDay')}
                            value={registerDay}
                            onValueChange={(value) => {
                              setRegisterDay(value);
                              if (errors.registerDay && value) {
                                setErrors((prev) => ({ ...prev, registerDay: null }));
                              }
                              continueIfOpenedByNav('registerDay');
                            }}
                            items={loanDayOptions}
                            placeholder={t('customer.selectRegisterDay')}
                            error={errors.registerDay}
                            style={styles.existingPickerCompact}
                            editable={false}
                            required
                          />
                        </View>
                      )}
                    </View>

                    <View ref={bindStep('search')} onLayout={recordStepY('search')}>
                      <Text style={styles.existingSearchLabel}>
                        {t('customer.searchCustomer')}
                        <Text style={styles.labelRequiredMark}> *</Text>
                      </Text>
                      <SearchByInput
                        inputRef={existingSearchRef}
                        value={existingSearch}
                        onChangeText={setExistingSearch}
                        searchBy={searchBy}
                        onSearchByChange={setSearchBy}
                        onFocus={handleFieldFocus('search', existingSearchRef)}
                        onSubmitEditing={dismissKeyboard}
                        containerStyle={styles.existingSearchByContainer}
                      />
                      {searchLoading && (
                        <View style={styles.existingSearchLoadingRow}>
                          <ActivityIndicator size="small" color={COLORS.primary} />
                          <Text style={styles.existingSearchLoadingText}>
                            {t('common.loading')}
                          </Text>
                        </View>
                      )}
                      {searchError && !searchLoading && (
                        <Text style={styles.searchErrorText}>{searchError}</Text>
                      )}
                    </View>

                    {searchResults.length > 0 &&
                      !searchLoading &&
                      (existingListExpanded || !selectedExistingCustomer
                        ? searchResults
                        : [selectedExistingCustomer]
                      ).map((item, index) => {
                        const isSelected = String(item.id) === String(searchedCustomerId)
                          || (selectedExistingCustomer && String(item.id) === String(selectedExistingCustomer.id));
                        const isCollapsedSelection = isSelected && !existingListExpanded;
                        return (
                          <TouchableOpacity
                            key={item.id ?? item.customer_no ?? index}
                            style={isSelected ? styles.existingResultCardActive : styles.existingResultCard}
                            activeOpacity={0.85}
                            onPress={() => {
                              setSearchedCustomerId(item.id);
                              const hasOpenLoansForCustomer = Array.isArray(item.open_loans) && item.open_loans.length > 0;
                              resetExistingLoanEntryFields(item);
                              setShowExistingLoanForm(!hasOpenLoansForCustomer);
                              if (hasOpenLoansForCustomer) {
                                showError(t('common.error'), t('customer.customerHasOpenLoans'));
                              } else {
                                setExistingListExpanded(false);
                                void checkAadharStatus(
                                  item.loan_id ?? item.last_loan_id ?? null,
                                  { type: 'renewal', customerId: item.id },
                                );
                              }
                            }}
                          >
                            <View style={styles.existingResultHeaderRow}>
                              <Text style={[styles.existingResultName, styles.existingResultNameFlex]}>
                                {item.customer_name ?? '—'}
                              </Text>
                              {isSelected ? (
                                <TouchableOpacity
                                  onPress={() => setExistingListExpanded((open) => !open)}
                                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                  style={styles.existingExpandBtn}
                                >
                                  <Ionicons
                                    name={isCollapsedSelection ? 'chevron-down' : 'chevron-up'}
                                    size={22}
                                    color={COLORS.primary}
                                  />
                                </TouchableOpacity>
                              ) : null}
                            </View>

                            <Text style={styles.existingResultMeta}>
                              {t('customer.no')} {item.customer_no ?? '—'} ·{' '}
                              {item.customer_phone ?? '—'}
                              {(item.customer_registered_day ?? item.registered_day ?? item.register_day)
                                ? ` · ${item.customer_registered_day ?? item.registered_day ?? item.register_day}`
                                : ''}
                            </Text>

                            {item.customer_address ? (
                              <Text
                                style={styles.existingResultAddress}
                                numberOfLines={2}
                              >
                                {item.customer_address}
                              </Text>
                            ) : null}

                            {Array.isArray(item.open_loans) && item.open_loans.length > 0 ? (
                              <View style={styles.openLoansBadge}>
                                <Ionicons
                                  name="information-circle"
                                  size={20}
                                  color={COLORS.warning}
                                />
                                <Text style={styles.openLoansText}>
                                  {t('customer.customerHasOpenLoans')}
                                </Text>
                              </View>
                            ) : (
                              <View style={styles.canSubmitBadge}>
                                <Ionicons
                                  name="checkmark-circle"
                                  size={20}
                                  color={COLORS.success}
                                />
                                <Text style={styles.canSubmitText}>
                                  {t('customer.noOpenLoansCanSubmit')}
                                </Text>
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}

                    {customerType === 'Existing' && canSubmitLoanForExisting && showExistingLoanForm && (
                      <View style={styles.existingLoanForm}>
                        {renderPhoneFields()}
                        <View ref={bindStep('loanAmount')} onLayout={recordStepY('loanAmount')}>
                          <Input
                            ref={loanAmountRef}
                            label={t('customer.loanAmount')}
                            value={loanAmount}
                            onChangeText={handleLoanAmountChange}
                            onFocus={handleFieldFocus('loanAmount', loanAmountRef)}
                            placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                            keyboardType="number-pad"
                            error={errors.loanAmount}
                            required
                            returnKeyType="next"
                            blurOnSubmit={false}
                            submitBehavior="submit"
                            onSubmitEditing={() => goToNextFrom('loanAmount')}
                          />
                        </View>



                        <View ref={bindStep('aathayam')} onLayout={recordStepY('aathayam')}>
                          <Input
                            ref={aathayamRef}
                            label={t('loan.interestAmount') || 'Interest amount'}
                            value={aathayamAmount}
                            onChangeText={handleFeeAmountChange(setAathayamAmount, 'aathayamAmount')}
                            onFocus={handleFieldFocus('aathayam', aathayamRef)}
                            placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                            keyboardType="number-pad"
                            error={errors.aathayamAmount}
                            required
                            returnKeyType="done"
                            blurOnSubmit
                            submitBehavior="submit"
                            onSubmitEditing={() => goToNextFrom('aathayam')}
                          />
                        </View>
                        <View ref={bindStep('magimai')} onLayout={recordStepY('magimai')}>
                          <Input
                            ref={magimaiRef}
                            label={t('loan.processingFees') || 'Processing fees'}
                            value={magimaiAmount}
                            onChangeText={handleFeeAmountChange(setMagimaiAmount, 'magimaiAmount')}
                            onFocus={handleFieldFocus('magimai', magimaiRef)}
                            placeholder={language === 'en' ? 'Enter amount' : 'தொகையை உள்ளிடவும்'}
                            keyboardType="number-pad"
                            error={errors.magimaiAmount}
                            required
                            returnKeyType="next"
                            blurOnSubmit={false}
                            submitBehavior="submit"
                            onSubmitEditing={() => goToNextFrom('magimai')}
                          />
                        </View>

                        <View onLayout={recordStepY('aadhar')}>
                          {/* {renderImageSection(t('customer.aadharImage'), aadharImage, 'aadhar', 'aadharImage', true)} */}
                          <AadharImageField
                            aadharPresent={aadharPresent}
                            checking={aadharCheckLoading}
                            checkError={aadharCheckError}
                            value={aadharImage}
                            onChange={(img) => {
                              setAadharImage(img);
                              if (errors.aadharImage) {
                                setErrors((prev) => ({ ...prev, aadharImage: '' }));
                              }
                            }}
                            error={errors.aadharImage}
                            disabled={loading}
                            required={false}
                          />
                        </View>
                        <View onLayout={recordStepY('customerPhoto')}>
                          {renderImageSection(t('customer.customerPhoto'), customerPhoto, 'customer', 'customerPhoto', true)}
                        </View>
                        <View onLayout={recordStepY('addressProof')}>
                          {renderImageSection(t('customer.addressProof'), addressProof, 'address', 'addressProof', true)}
                        </View>
                      </View>
                    )}
                  </View>
                )}
              </KeyboardAwareScrollView>

              {customerType === 'New' && (
                <View style={[styles.fixedBottomContainer, { paddingBottom: keyboardHeight > 0 ? keyboardHeight : Math.max(insets.bottom, Platform.OS === 'android' ? 56 : 20) }]}>
                  <Button
                    title={t('customer.createCustomer')}
                    onPress={handleSubmit}
                    loading={loading}
                    style={styles.submitButton}
                  />
                </View>
              )}
              {customerType === 'Existing' && (
                <View style={[styles.fixedBottomContainer, { paddingBottom: keyboardHeight > 0 ? keyboardHeight : Math.max(insets.bottom, Platform.OS === 'android' ? 56 : 20) }]}>
                  <Button
                    title={t('loan.createLoan')}
                    onPress={handleSubmit}
                    loading={loading}
                    disabled={!canSubmitLoanForExisting || !showExistingLoanForm}
                    style={styles.submitButton}
                  />
                </View>
              )}
              <ImagePreviewModal
                visible={!!previewImage}
                uri={previewImage?.uri ?? null}
                title={previewImage?.title ?? ''}
                onClose={() => setPreviewImage(null)}
              />

              <Modal
                visible={showAddCityModal}
                transparent
                animationType="fade"
                statusBarTranslucent
                onRequestClose={handleCloseAddCity}
              >
                <KeyboardAvoidingView
                  style={styles.addCityOverlay}
                  behavior="padding"
                >
                  <Pressable style={styles.addCityBackdrop} onPress={handleCloseAddCity} />
                  <View style={styles.addCityCard}>
                    <Text style={styles.addCityTitle}>{t('customer.addCity')}</Text>
                    <View style={styles.voiceFieldRow}>
                      <TextInput
                        ref={addCityInputRef}
                        style={[styles.addCityInput, styles.voiceFieldInput]}
                        value={newCityName}
                        onChangeText={(text) => {
                          setNewCityName(text);
                          if (addCityError) setAddCityError('');
                        }}
                        placeholder={t('customer.enterCityName')}
                        placeholderTextColor={COLORS.text.tertiary}
                        showSoftInputOnFocus
                        blurOnSubmit={false}
                        onSubmitEditing={handleAddCity}
                      />
                      <VoiceMicButton
                        value={newCityName}
                        onChangeText={(text) => {
                          setNewCityName(text);
                          if (addCityError) setAddCityError('');
                        }}
                      />
                    </View>
                    {addCityError ? <Text style={styles.addCityError}>{addCityError}</Text> : null}
                    <View style={styles.addCityActions}>
                      <TouchableOpacity
                        style={styles.addCityCancelBtn}
                        onPress={handleCloseAddCity}
                        disabled={addingCity}
                      >
                        <Text style={styles.addCityCancelText}>{t('common.cancel')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.addCitySaveBtn, addingCity && styles.addCitySaveBtnDisabled]}
                        onPress={handleAddCity}
                        disabled={addingCity}
                      >
                        {addingCity ? (
                          <ActivityIndicator color={COLORS.white} />
                        ) : (
                          <Text style={styles.addCitySaveText}>{t('common.save')}</Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>
                </KeyboardAvoidingView>
              </Modal>
            </SafeAreaView>
          );
        };

        const styles = StyleSheet.create({
          container: {
            flex: 1,
            backgroundColor: COLORS.background,
          },
          radioRow: {
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: SIZES.padding,
            paddingVertical: SIZES.base,
            paddingRight: 10,
            backgroundColor: COLORS.white,
            borderBottomWidth: 1,
            borderBottomColor: COLORS.border,
          },
          radioOption: {
            flexDirection: 'row',
            alignItems: 'center',
            marginRight: SIZES.padding * 1.5,
          },
          radioOptionActive: {},
          radioCircle: {
            width: 20,
            height: 20,
            borderRadius: 10,
            borderWidth: 2,
            borderColor: COLORS.border,
            alignItems: 'center',
            justifyContent: 'center',
          },
          radioCircleActive: {
            borderColor: COLORS.primary,
          },
          radioCircleInner: {
            width: 10,
            height: 10,
            borderRadius: 5,
            backgroundColor: COLORS.primary,
          },
          radioLabel: {
            fontSize: SIZES.body2,
            color: COLORS.primary,
            marginLeft: SIZES.base,
            padding: 4,
          },
          radioLabelActive: {
            color: COLORS.primary,
            fontWeight: '600',
          },
          existingSection: {
            padding: SIZES.padding,
          },
          existingPickerGrid: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: SIZES.base,
            marginBottom: SIZES.padding,
          },
          existingPickerGridItem: {
            flex: 1,
            minWidth: 0,
          },
          existingPickerCompact: {
            marginBottom: 0,
          },
          existingSearchLabel: {
            fontSize: SIZES.body2, // Increased font size for label
            fontWeight: '600', // Added font weight for emphasis
            color: COLORS.primary,
            marginBottom: SIZES.base,
          },
          existingSearchByContainer: {
            backgroundColor: COLORS.white,
            marginBottom: SIZES.base,
          },
          existingSearchLoadingRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            paddingVertical: SIZES.base,
          },
          existingSearchLoadingText: {
            fontSize: SIZES.body3,
            color: COLORS.text.secondary,
          },
          searchInputWrap: {
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: COLORS.white,
            borderWidth: 1,
            borderColor: COLORS.border,
            borderRadius: SIZES.radius,
            paddingHorizontal: SIZES.padding,
            marginBottom: SIZES.base,
          },
          searchIcon: {
            marginRight: SIZES.base,
          },
          searchInput: {
            flex: 1,
            paddingVertical: SIZES.padding,
            fontSize: SIZES.body4, // Reduced font size for placeholder
            color: COLORS.black,
          },
          searchLoader: {
            marginLeft: SIZES.base,
          },
          searchErrorText: {
            fontSize: SIZES.body3,
            color: COLORS.error,
            marginBottom: SIZES.base,
          },
          existingResultCard: {
            backgroundColor: COLORS.white,
            borderRadius: SIZES.radius,
            padding: SIZES.padding,
            borderWidth: 1,
            borderColor: COLORS.border,
          },
          existingResultCardActive: {
            backgroundColor: COLORS.white,
            borderRadius: SIZES.radius,
            padding: SIZES.padding,
            borderWidth: 2,
            borderColor: COLORS.primary,
          },
          existingResultName: {
            fontSize: SIZES.body1,
            fontWeight: '600',
            color: COLORS.text.primary,
            marginBottom: SIZES.base / 2,
          },
          existingResultHeaderRow: {
            flexDirection: 'row',
            alignItems: 'center',
            marginBottom: SIZES.base / 2,
          },
          existingResultNameFlex: {
            flex: 1,
            marginBottom: 0,
            marginRight: SIZES.base,
          },
          existingExpandBtn: {
            padding: 4,
          },
          existingResultMeta: {
            fontSize: SIZES.body3,
            color: COLORS.text.secondary,
            marginBottom: SIZES.base / 2,
          },
          existingResultAddress: {
            fontSize: SIZES.body3,
            color: COLORS.text.tertiary,
            marginBottom: SIZES.base,
          },
          existingLoanForm: {
            marginTop: SIZES.padding,
          },
          openLoansBadge: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            backgroundColor: 'rgba(255,193,7,0.15)',
            padding: SIZES.base,
            borderRadius: SIZES.radius,
          },
          openLoansText: {
            flex: 1,
            fontSize: SIZES.body3,
            color: COLORS.text.secondary,
            marginLeft: SIZES.base,
          },
          canSubmitBadge: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            backgroundColor: 'rgba(40,167,69,0.15)',
            padding: SIZES.base,
            borderRadius: SIZES.radius,
          },
          canSubmitText: {
            flex: 1,
            fontSize: SIZES.body3,
            color: COLORS.text.secondary,
            marginLeft: SIZES.base,
          },
          keyboardContainer: {
            flex: 1,
          },
          scrollView: {
            flex: 1,
          },
          scrollContent: {
            padding: SIZES.padding,
            paddingBottom: 180,
          },
          imageSection: {
            marginBottom: SIZES.margin,
          },
          imageLabel: {
            fontSize: SIZES.body2,
            fontWeight: '500',
            color: COLORS.primary,
            marginBottom: SIZES.base / 2,
          },
          imageLabelRequired: {
            color: COLORS.error,
            fontWeight: '600',
          },
          labelRequiredMark: {
            color: COLORS.error,
            fontWeight: '600',
          },
          imagePreview: {
            position: 'relative',
            width: '100%',
            height: 120,
            borderRadius: SIZES.radius,
            overflow: 'hidden',
          },
          image: {
            width: '100%',
            height: '100%',
          },
          previewHint: {
            position: 'absolute',
            bottom: 6,
            right: 6,
            backgroundColor: 'rgba(0,0,0,0.45)',
            borderRadius: 10,
            paddingHorizontal: 6,
            paddingVertical: 2,
            flexDirection: 'row',
            alignItems: 'center',
          },
          previewHintText: {
            color: COLORS.white,
            fontSize: 10,
            marginLeft: 2,
          },
          removeImageButton: {
            position: 'absolute',
            top: 5,
            right: 5,
            backgroundColor: 'rgba(0,0,0,0.5)',
            borderRadius: 12,
          },
          imageOptionsWrap: {
            position: 'relative',
            minHeight: 120,
            justifyContent: 'center',
          },
          imageOptions: {
            flexDirection: 'row',
            justifyContent: 'space-between',
          },
          imageOptionButton: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            padding: SIZES.padding,
            borderWidth: 2,
            borderColor: COLORS.border,
            borderStyle: 'dashed',
            borderRadius: SIZES.radius,
            backgroundColor: COLORS.lightGray,
            marginHorizontal: SIZES.base / 2,
          },
          imageOptionText: {
            fontSize: SIZES.body3,
            color: COLORS.text.secondary,
            marginTop: SIZES.base / 2,
            fontWeight: '500',
          },
          errorText: {
            color: COLORS.error,
            fontSize: SIZES.body4,
            marginTop: SIZES.base / 2,
          },
          fixedBottomContainer: {
            backgroundColor: COLORS.white,
            paddingHorizontal: SIZES.padding,
            paddingTop: SIZES.padding,
            borderTopWidth: 1,
            borderTopColor: COLORS.border,
            zIndex: 2,
            elevation: 12,
          },
          submitButton: {
            minHeight: 52,
          },
          addCityOverlay: {
            flex: 1,
            justifyContent: 'center',
            alignItems: 'center',
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          addCityBackdrop: {
            ...StyleSheet.absoluteFillObject,
          },
          addCityCard: {
            width: '88%',
            maxWidth: 400,
            backgroundColor: COLORS.white,
            borderRadius: SIZES.radius * 1.5,
            padding: SIZES.padding,
            zIndex: 1,
          },
          addCityTitle: {
            fontSize: SIZES.h3,
            fontWeight: '600',
            color: COLORS.text.secondary,
            marginBottom: SIZES.padding,
          },
          voiceFieldRow: {
            flexDirection: 'row',
            alignItems: 'center',
            marginBottom: SIZES.padding,
          },
          voiceFieldInput: {
            flex: 1,
            marginBottom: 0,
          },
          addCityInput: {
            borderWidth: 1,
            borderColor: COLORS.border,
            borderRadius: SIZES.radius,
            paddingHorizontal: SIZES.padding,
            paddingVertical: 10,
            fontSize: SIZES.body2,
            color: COLORS.black,
            marginBottom: SIZES.padding,
          },
          addCityError: {
            color: COLORS.error,
            fontSize: SIZES.body4,
            marginTop: -SIZES.base,
            marginBottom: SIZES.padding,
          },
          addCityActions: {
            flexDirection: 'row',
            gap: SIZES.base,
          },
          addCityCancelBtn: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 44,
            borderRadius: SIZES.radius,
            backgroundColor: COLORS.lightGray,
          },
          addCityCancelText: {
            fontSize: SIZES.body2,
            fontWeight: '600',
            color: COLORS.text.secondary,
          },
          addCitySaveBtn: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 44,
            borderRadius: SIZES.radius,
            backgroundColor: COLORS.primary,
          },
          addCitySaveBtnDisabled: {
            opacity: 0.7,
          },
          addCitySaveText: {
            fontSize: SIZES.body2,
            fontWeight: '600',
            color: COLORS.white,
          },
        });

        export default CustomerWithLoanScreen;
