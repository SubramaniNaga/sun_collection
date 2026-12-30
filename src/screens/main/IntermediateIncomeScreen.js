import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { getImageUrl } from '../../api/apiClient';
import { apiServices } from '../../api/services/apiServices';
import AadharImageField from '../../components/common/AadharImageField';
import FormPicker from '../../components/common/FormPicker';
import Header from '../../components/common/Header';
import HeaderDayFilter from '../../components/common/HeaderDayFilter';
import Input from '../../components/common/Input';
import ListLoadError from '../../components/common/ListLoadError';
import PaginationListFooter from '../../components/common/PaginationListFooter';
import ProfileImage from '../../components/common/ProfileImage';
import SearchByInput from '../../components/common/SearchByInput';
import VoiceMicButton from '../../components/common/VoiceMicButton';
import { COLORS, SIZES } from '../../constants/theme';
import { DEBOUNCE_MS_DEFAULT, useDebouncedValue } from '../../hooks/useDebouncedValue';
import Collection from '../../models/Collection';
import { useLanguage } from '../../store/LanguageContext';
import { buildPaymentFormDataWithAadhar, useAadharCheck } from '../../utils/aadharCollectionHelper';
import { getApiErrorMessage, showAlert, showError, showErrorWithRetry, showInfo, showSuccess, throwIfApiFailed } from '../../utils/alertService';
import { clampAmountAgainstLimit, exceedsAmountLimit, formatAmountPlain, formatCurrency } from '../../utils/amountFormatters';
import { guardAttendanceGatedEntry } from '../../utils/attendanceEntryGate';
import { getRegisterDayNameFromDate } from '../../utils/dateFormatter';
import { findLoanTypeOption, mapLoanTypesToOptions, resolveAgentLoanDefaults } from '../../utils/loanTypeHelper';
import { safeGoBack } from '../../utils/navigationHelpers';
import { capturePaymentLocation, confirmProceedWithoutLocation } from '../../utils/paymentLocationHelper';

const LIMIT = 10;
/** true = fill renewal fields from the Edai Varavu list row; false = empty fields for manual entry */
const prefill_data = false;
/** true = tapping a card with balance_amount 0 asks for loan renewal; false = show "no balance to collect" */
const renewal_on_zero_balance = true;


const REGISTER_DAY_VALUES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

const formatCurrencyOrDash = (val) => {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (Number.isNaN(n)) return '—';
  return formatCurrency(val);
};

const parseCollectionsFromResponse = (response) => {
  const data = response?.data ?? response;
  if (Array.isArray(data?.collections)) return data.collections;
  if (Array.isArray(data?.response)) return data.response;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data)) return data;
  if (Array.isArray(response?.collections)) return response.collections;
  if (Array.isArray(response?.response)) return response.response;
  if (Array.isArray(response?.data)) return response.data;
  return [];
};

const getPaymentResponseData = (response) => {
  const payload = response?.data ?? response;
  return payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data
    : payload;
};

/** Loan closed / eligible for renewal when payment success has loan_status 6. */
const getLoanStatusFromPaymentResponse = (response) => {
  const nested = getPaymentResponseData(response);
  const payload = response?.data ?? response;
  return (
    nested?.loan_status ??
    payload?.loan_status ??
    nested?.loan?.loan_status ??
    payload?.loan?.loan_status ??
    nested?.collection?.loan_status ??
    response?.loan_status ??
    null
  );
};

const getBalanceAmountFromPaymentResponse = (response) => {
  const nested = getPaymentResponseData(response);
  const payload = response?.data ?? response;
  return (
    nested?.balance_amount ??
    nested?.loan_balance_amount ??
    payload?.balance_amount ??
    payload?.loan_balance_amount ??
    nested?.loan?.balance_amount ??
    null
  );
};

const isLoanStatusEligibleForRenewal = (status) => Number(status) === 6;

const isBalanceEligibleForRenewal = (balance) => {
  if (balance === null || balance === undefined || balance === '') return false;
  const amount = Number(balance);
  return !Number.isNaN(amount) && amount === 0;
};

const shouldAskLoanRenewal = (response) => (
  isBalanceEligibleForRenewal(getBalanceAmountFromPaymentResponse(response))
  || isLoanStatusEligibleForRenewal(getLoanStatusFromPaymentResponse(response))
);

const sanitizePhoneDigits = (raw) => {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.slice(0, 10);
};

const validateIndianMobile = (raw, t, { required = false } = {}) => {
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

const KEYBOARD_FALLBACK_HEIGHT = 280;

const IntermediateIncomeScreen = ({ navigation }) => {
  const { t, language } = useLanguage();
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBy, setSearchBy] = useState('customer_no');
  const [registerDayFilter, setRegisterDayFilter] = useState(() => getRegisterDayNameFromDate());
  const debouncedSearchQuery = useDebouncedValue(searchQuery, DEBOUNCE_MS_DEFAULT);
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadErrorMessage, setLoadErrorMessage] = useState('');
  const fetchListRef = useRef(async () => { });
  const [refreshing, setRefreshing] = useState(false);
  const [pagination, setPagination] = useState({
    currentPage: 1,
    hasNextPage: false,
    totalPages: 1,
    totalRecords: 0,
  });
  const fetchRequestIdRef = useRef(0);
  const loadMoreLockRef = useRef(false);

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedCollection, setSelectedCollection] = useState(null);
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [collectedAmount, setCollectedAmount] = useState('');
  const [remarks, setRemarks] = useState('');
  const collectedAmountRef = useRef(null);
  const remarksRef = useRef(null);
  const paymentScrollRef = useRef(null);
  const amountFieldYRef = useRef(0);
  const remarksFieldYRef = useRef(0);
  const loanAmountRef = useRef(null);
  const loanPeriodRef = useRef(null);
  const renewalCustomerPhoneRef = useRef(null);
  const renewalAdditionalPhoneRef = useRef(null);
  const aathayamRef = useRef(null);
  const magimaiRef = useRef(null);
  const [loanTypePickerOpen, setLoanTypePickerOpen] = useState(false);
  const [renewalDayPickerOpen, setRenewalDayPickerOpen] = useState(false);
  const navOpenedRef = useRef(null);
  const [paymentErrors, setPaymentErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    aadharPresent,
    aadharCheckLoading,
    aadharCheckError,
    aadharImage,
    setAadharImage,
    checkAadharStatus,
    resetAadharState,
  } = useAadharCheck();
  const [paymentKeyboardHeight, setPaymentKeyboardHeight] = useState(0);
  const lastKeyboardHeightRef = useRef(KEYBOARD_FALLBACK_HEIGHT);
  const [photoModalVisible, setPhotoModalVisible] = useState(false);
  const [photoModalUri, setPhotoModalUri] = useState(null);

  const [showRenewalForm, setShowRenewalForm] = useState(false);
  const [renewalCollection, setRenewalCollection] = useState(null);
  const [loanTypeOptions, setLoanTypeOptions] = useState([]);
  const [loanTypesLoading, setLoanTypesLoading] = useState(false);
  const [loanTypeId, setLoanTypeId] = useState('');
  const [renewalCustomerPhone, setRenewalCustomerPhone] = useState('');
  const [renewalAdditionalPhone, setRenewalAdditionalPhone] = useState('');
  const [loanAmount, setLoanAmount] = useState('');
  const [loanPeriod, setLoanPeriod] = useState('');
  const [aathayamAmount, setAathayamAmount] = useState('');
  const [magimaiAmount, setMagimaiAmount] = useState('');
  const [renewalDay, setRenewalDay] = useState('');
  const [renewalErrors, setRenewalErrors] = useState({});
  const [renewalSubmitting, setRenewalSubmitting] = useState(false);
  const [isLoanTypeDisabled, setIsLoanTypeDisabled] = useState(false);
  const [isLoanPeriodDisabled, setIsLoanPeriodDisabled] = useState(false);

  const registerDayOptions = useMemo(
    () => REGISTER_DAY_VALUES.map((value) => ({
      label: t(`customer.${value.toLowerCase()}`),
      value,
    })),
    [t],
  );

  const selectedLoanTypeLabel = loanTypeOptions.find((o) => o.value === loanTypeId)?.label ?? '';
  const periodUnit = (() => {
    const lower = String(selectedLoanTypeLabel).toLowerCase();
    if (lower === 'daily') return t('loan.days') || 'days';
    if (lower === 'weekly') return t('loan.weeks') || 'weeks';
    if (lower === 'monthly') return t('loan.months') || 'months';
    return t('loan.months') || 'months';
  })();
  const isWeeklyLoanType = String(selectedLoanTypeLabel).toLowerCase() === 'weekly';
  const [loadedQueryKey, setLoadedQueryKey] = useState(null);
  const activeQueryKey = `${registerDayFilter}|${searchBy}|${String(debouncedSearchQuery || '').trim()}`;
  const isSearchPending =
    String(searchQuery).trim() !== String(debouncedSearchQuery || '').trim();
  const showListLoader =
    (loading && !refreshing) ||
    isSearchPending ||
    (!refreshing && loadedQueryKey !== activeQueryKey);

  const buildSearchParams = useCallback(
    (query) => {
      const trimmed = (query || '').trim();
      if (!trimmed) return {};
      return { [searchBy]: trimmed };
    },
    [searchBy],
  );

  const fetchList = useCallback(async (page = 1, append = false, skipPageLoader = false) => {
    const isPageOne = page === 1 && !append;
    const requestId = isPageOne ? ++fetchRequestIdRef.current : fetchRequestIdRef.current;
    try {
      if (isPageOne && !skipPageLoader) {
        setLoading(true);
        loadMoreLockRef.current = false;
      }

      const response = await apiServices.collection.getRegisteredDayCollections({
        page,
        limit: LIMIT,
        registered_day: registerDayFilter,
        ...buildSearchParams(debouncedSearchQuery),
      });
      throwIfApiFailed(response, t('collection.failedToLoad'));

      if (requestId !== fetchRequestIdRef.current) return;

      const raw = parseCollectionsFromResponse(response);
      const models = Collection.fromApiResponseArray(raw);
      const pag = response?.pagination || response?.data?.pagination || {};

      const currentPage = Number(pag.page ?? pag.currentPage ?? page);
      const totalPages = Number(
        pag.totalPages ?? (pag.totalRecords && pag.limit ? Math.ceil(pag.totalRecords / pag.limit) : 1)
      );
      const hasNextPage =
        pag.hasNextPage != null
          ? Boolean(pag.hasNextPage)
          : currentPage < totalPages;

      setList((prev) => {
        if (!append) return models;
        const existingIds = new Set(prev.map((item) => item.id));
        const newItems = models.filter((item) => !existingIds.has(item.id));
        return [...prev, ...newItems];
      });

      setPagination({
        currentPage,
        hasNextPage,
        totalPages,
        totalRecords: pag.totalRecords != null ? Number(pag.totalRecords) : 0,
      });
      if (isPageOne) {
        setLoadFailed(false);
        setLoadErrorMessage('');
        setLoadedQueryKey(activeQueryKey);
      }
    } catch (err) {
      if (requestId !== fetchRequestIdRef.current) return;
      if (isPageOne) {
        const msg = getApiErrorMessage(err, t('collection.failedToLoad'));
        setList([]);
        setLoadFailed(true);
        setLoadErrorMessage(msg);
        setLoadedQueryKey(activeQueryKey);
        showErrorWithRetry(t('common.error'), msg, () => {
          void fetchListRef.current?.(1, false);
        }, { ok: t('common.ok'), retry: t('common.retry') });
      }
    } finally {
      if (requestId !== fetchRequestIdRef.current) return;
      if (isPageOne) setLoading(false);
      setLoadingMore(false);
      setRefreshing(false);
      loadMoreLockRef.current = false;
    }
  }, [activeQueryKey, registerDayFilter, debouncedSearchQuery, buildSearchParams, t]);
  fetchListRef.current = fetchList;

  useEffect(() => {
    fetchRequestIdRef.current += 1;
    setList([]);
    setLoading(true);
    setLoadingMore(false);
    loadMoreLockRef.current = false;
    setPagination({ currentPage: 1, hasNextPage: false, totalPages: 1, totalRecords: 0 });
  }, [registerDayFilter, searchBy, debouncedSearchQuery]);

  useEffect(() => {
    fetchList(1, false);
  }, [fetchList]);

  useEffect(() => {
    if (!showRenewalForm) return undefined;
    let cancelled = false;
    setLoanTypesLoading(true);
    apiServices.loan
      .getLoanTypesByLine()
      .then(async (types) => {
        if (cancelled) return;
        const options = mapLoanTypesToOptions(types);
        setLoanTypeOptions(options);

        // Prefer the loan type of the loan being renewed (e.g., Weekly) over the agent's login default.
        const collectionTypeId =
          renewalCollection?.loanTypeId != null ? String(renewalCollection.loanTypeId) : '';
        const matchedFromCollection =
          findLoanTypeOption(options, collectionTypeId) ||
          findLoanTypeOption(options, renewalCollection?.loanTypeName);

        if (matchedFromCollection) {
          const nextPeriod =
            matchedFromCollection.loanPeriod ||
            (renewalCollection?.loanPeriod != null ? String(renewalCollection.loanPeriod) : '');
          setLoanTypeId(matchedFromCollection.value);
          setLoanPeriod(nextPeriod);
          setIsLoanTypeDisabled(false);
          setIsLoanPeriodDisabled(Boolean(matchedFromCollection.loanPeriod));
          return;
        }

        const agent = await resolveAgentLoanDefaults(options);
        if (cancelled) return;
        if (agent.loanTypeId) {
          setLoanTypeId(agent.loanTypeId);
          setLoanPeriod(agent.loanPeriod);
          setIsLoanTypeDisabled(agent.disableType);
          setIsLoanPeriodDisabled(agent.disablePeriod);
        }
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
  }, [showRenewalForm, renewalCollection, t]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || !pagination.hasNextPage || loadMoreLockRef.current) return;
    loadMoreLockRef.current = true;
    setLoadingMore(true);
    fetchList(pagination.currentPage + 1, true);
  }, [loading, loadingMore, pagination, fetchList]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    fetchList(1, false, true);
  }, [fetchList]);

  const handlePhonePress = (phoneNumber) => {
    if (!phoneNumber) return;
    Linking.openURL(`tel:${phoneNumber}`).catch(() => {
      showError(t('common.error'), t('collection.call'));
    });
  };

  const handleMapPress = (address) => {
    if (!address || !String(address).trim()) {
      showError(t('common.error'), t('collection.map'));
      return;
    }
    const encodedAddress = encodeURIComponent(String(address).trim());
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodedAddress}`).catch(() => {
      showError(t('common.error'), t('collection.map'));
    });
  };

  const renderActionIcons = (collection) => (
    <View style={styles.collectionCardIconsRow}>
      <TouchableOpacity
        style={styles.collectionCardIconButton}
        onPress={() => handleMapPress(collection.customerAddress)}
      >
        <Ionicons name="map-outline" size={18} color={COLORS.primary} />
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.collectionCardIconButton}
        onPress={() => handlePhonePress(collection.customerPhone)}
      >
        <Ionicons name="call" size={18} color={COLORS.primary} />
      </TouchableOpacity>
    </View>
  );

  const shouldAllowPaymentWhenBalanceZero = (collection) => {
    const balanceAmount = parseFloat(collection?.balanceAmount) || 0;
    const completedCount = parseInt(collection?.completedCount, 10) || 0;
    if (balanceAmount !== 0) return true;
    return completedCount === 0;
  };

  const openPaymentModal = (collection) => {
    if (!guardAttendanceGatedEntry(t)) return;
    setSelectedCollection(collection);
    setPaymentMode('Cash');
    setCollectedAmount('');
    setRemarks('');
    setPaymentErrors({});
    setShowPaymentModal(true);
    // void checkAadharStatus(collection?.loanId);
    void checkAadharStatus(collection?.loanId, {
      type: 'renewal',
      customerId: collection?.customerId ?? collection?.customer_id,
    });
  };

  const handleItemPress = (item) => {
    if (!guardAttendanceGatedEntry(t)) return;
    const collection = item instanceof Collection ? item : new Collection(item);
    const balanceAmount = parseFloat(collection.balanceAmount) || 0;
    if (balanceAmount === 0) {
      if (renewal_on_zero_balance) {
        askLoanRenewal(collection, { afterPayment: false });
        return;
      }
      showInfo('', t('collection.noBalanceToCollect'));
      return;
    }
    if (balanceAmount < 0 && !shouldAllowPaymentWhenBalanceZero(collection)) {
      showInfo('', t('collection.noBalanceToCollect'));
      return;
    }
    openPaymentModal(collection);
  };

  const handleClosePaymentModal = () => {
    Keyboard.dismiss();
    setPaymentKeyboardHeight(0);
    setShowPaymentModal(false);
    setSelectedCollection(null);
    setPaymentMode('Cash');
    setCollectedAmount('');
    setRemarks('');
    setPaymentErrors({});
    resetAadharState();
  };

  useEffect(() => {
    if (!showPaymentModal) {
      setPaymentKeyboardHeight(0);
      return undefined;
    }

    const applyKeyboardHeight = (event) => {
      const height = event?.endCoordinates?.height ?? 0;
      if (height <= 0) return;
      lastKeyboardHeightRef.current = height;
      setPaymentKeyboardHeight(height);
    };

    const showSubs = [
      Keyboard.addListener('keyboardDidShow', applyKeyboardHeight),
      Keyboard.addListener('keyboardWillShow', applyKeyboardHeight),
    ];
    const hideSubs = [
      Keyboard.addListener('keyboardDidHide', () => setPaymentKeyboardHeight(0)),
      Keyboard.addListener('keyboardWillHide', () => setPaymentKeyboardHeight(0)),
    ];

    return () => {
      showSubs.forEach((sub) => sub.remove());
      hideSubs.forEach((sub) => sub.remove());
    };
  }, [showPaymentModal]);

  const scrollPaymentToField = (y) => {
    paymentScrollRef.current?.scrollTo({
      y: Math.max(0, y - 12),
      animated: true,
    });
  };

  const ensurePaymentScrollRoom = () => {
    setPaymentKeyboardHeight((current) => (
      current > 0 ? current : lastKeyboardHeightRef.current || KEYBOARD_FALLBACK_HEIGHT
    ));
  };

  const validatePaymentForm = () => {
    const errors = {};
    if (!collectedAmount || collectedAmount.trim() === '') {
      errors.collectedAmount = t('collection.collectedAmountRequired');
    } else {
      const amount = parseFloat(collectedAmount);
      if (isNaN(amount) || amount <= 0) {
        errors.collectedAmount = t('collection.collectedAmountInvalid');
      } else if (selectedCollection) {
        const balanceAmount = parseFloat(selectedCollection.balanceAmount) || 0;
        const completedCount = parseInt(selectedCollection.completedCount, 10) || 0;
        const isInitialZeroBalance = balanceAmount === 0 && completedCount === 0;
        if (!isInitialZeroBalance && amount > balanceAmount) {
          errors.collectedAmount = `${t('collection.collectedAmountExceed')} (${selectedCollection.getFormattedBalanceAmount()})`;
        }
      }
    }
    if (aadharCheckLoading) {
      errors.aadharImage = t('common.loading');
    }
    // Optional on Intermediate Income / Renewal screen: do not block submit when Aadhar is missing or check fails.

    setPaymentErrors(errors);
    return Object.keys(errors).length === 0;
  };

  useEffect(() => {
    if (!aadharCheckLoading && paymentErrors.aadharImage === t('common.loading')) {
      setPaymentErrors((prev) => ({ ...prev, aadharImage: '' }));
    }
  }, [aadharCheckLoading, paymentErrors.aadharImage, t]);

  const openRenewalForm = (collection) => {
    setRenewalCollection(collection);
    setRenewalErrors({});
    setRenewalCustomerPhone(sanitizePhoneDigits(collection?.customerPhone));
    setRenewalAdditionalPhone(sanitizePhoneDigits(collection?.additionalCustomerPhone));
    setLoanTypeId('');
    setLoanPeriod('');
    setIsLoanTypeDisabled(false);
    setIsLoanPeriodDisabled(false);

    if (prefill_data) {
      setLoanAmount(collection?.loanAmount != null ? formatAmountPlain(collection.loanAmount) : '');
      setAathayamAmount(collection?.processingFees != null ? formatAmountPlain(collection.processingFees) : '');
      setMagimaiAmount(collection?.intrestAmount != null ? formatAmountPlain(collection.intrestAmount) : '');
    } else {
      setLoanAmount('');
      setAathayamAmount('');
      setMagimaiAmount('');
    }
    // Always prefill Loan Day from list row / filter (customer_registered_day || registered_day)
    setRenewalDay(
      collection?.registerDay ||
      registerDayFilter ||
      '',
    );
    setShowRenewalForm(true);
  };

  const askLoanRenewal = (collection, { afterPayment = false } = {}) => {
    showAlert({
      type: 'info',
      title: t('intermediateIncome.loanRenewalNeeded'),
      message: t('intermediateIncome.loanRenewalMessage'),
      buttons: [
        {
          text: t('common.no'),
          style: 'cancel',
          onPress: () => {
            if (afterPayment) {
              showSuccess(t('common.success'), t('success.collectionUpdated'));
              fetchList(1, false, true);
            }
          },
        },
        {
          text: t('common.yes'),
          onPress: () => openRenewalForm(collection),
        },
      ],
    });
  };

  const handleSubmitPayment = async () => {
    if (!guardAttendanceGatedEntry(t)) return;
    if (!validatePaymentForm()) return;
    if (!selectedCollection?.id) {
      showError(t('common.error'), t('collection.noCollections'));
      return;
    }

    setIsSubmitting(true);
    const collectionForRenewal = selectedCollection;
    try {
      let latitude = null;
      let longitude = null;
      try {
        const location = await capturePaymentLocation({ t });
        latitude = location.latitude;
        longitude = location.longitude;
      } catch (locationError) {
        const isUserCancelled = locationError?.message?.includes('user cancelled');
        if (isUserCancelled) {
          setIsSubmitting(false);
          return;
        }
        const shouldContinue = await confirmProceedWithoutLocation(t);
        if (!shouldContinue) {
          setIsSubmitting(false);
          return;
        }
      }

      const payload = {
        amount_paid: parseFloat(collectedAmount),
        payment_type: paymentMode,
      };
      if (latitude != null && longitude != null) {
        payload.latitude = latitude;
        payload.longitude = longitude;
      }
      if (remarks.trim()) {
        payload.notes = remarks.trim();
      }

      const requestBody =
        aadharPresent === false && aadharImage
          ? buildPaymentFormDataWithAadhar(payload, aadharImage)
          : payload;

      const paymentRes = await apiServices.collection.updateAmount(selectedCollection.id, requestBody);
      console.log('📋 IntermediateIncome: updateAmount FULL response:');
      console.log(JSON.stringify(paymentRes, null, 2));
      handleClosePaymentModal();

      const balanceAmount = getBalanceAmountFromPaymentResponse(paymentRes);
      const loanStatus = getLoanStatusFromPaymentResponse(paymentRes);
      console.log('📋 IntermediateIncome: renewal check:', { balanceAmount, loanStatus });
      if (shouldAskLoanRenewal(paymentRes)) {
        setTimeout(() => askLoanRenewal(collectionForRenewal, { afterPayment: true }), 350);
      } else {
        showSuccess(t('common.success'), t('success.collectionUpdated'));
        fetchList(1, false, true);
      }
    } catch (err) {
      showErrorWithRetry(
        t('common.error'),
        getApiErrorMessage(err, t('errors.somethingWentWrong')),
        handleSubmitPayment,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const closeRenewalForm = () => {
    setShowRenewalForm(false);
    setRenewalCollection(null);
    setRenewalCustomerPhone('');
    setRenewalAdditionalPhone('');
    setLoanTypeId('');
    setLoanPeriod('');
    setLoanTypesLoading(false);
    setRenewalErrors({});
    setIsLoanTypeDisabled(false);
    setIsLoanPeriodDisabled(false);
    fetchList(1, false, true);
  };

  const handleRenewalPhoneChange = (setter, errorKey) => (text) => {
    const numericValue = String(text || '').replace(/[^0-9]/g, '');
    if (numericValue.length > 0 && parseInt(numericValue[0], 10) <= 5) {
      return;
    }
    if (numericValue.length > 10) {
      return;
    }
    setter(numericValue);
    if (renewalErrors[errorKey]) {
      setRenewalErrors((prev) => ({ ...prev, [errorKey]: null }));
    }
  };

  const handleRenewalLoanAmountChange = (text) => {
    const digitsOnly = String(text ?? '').replace(/[^0-9]/g, '');
    setLoanAmount(digitsOnly);
    setRenewalErrors((prev) => {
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

  const handleRenewalFeeChange = (setter, errorKey) => (text) => {
    const digitsOnly = String(text ?? '').replace(/[^0-9]/g, '');
    const { value, exceeded, limit } = clampAmountAgainstLimit(digitsOnly, loanAmount);
    setter(value);
    setRenewalErrors((prev) => ({
      ...prev,
      [errorKey]: exceeded ? t('validation.amountExceed', { max: formatCurrency(limit) }) : null,
    }));
  };

  const validateRenewalForm = () => {
    const errors = {};
    if (!loanTypeId) errors.loanTypeId = t('customer.selectLoanType');
    const phoneError = validateIndianMobile(renewalCustomerPhone, t, { required: true });
    if (phoneError) errors.customerPhone = phoneError;
    const cleanAdditional = String(renewalAdditionalPhone || '').trim();
    const additionalError = validateIndianMobile(cleanAdditional, t, { required: false });
    if (additionalError) {
      errors.additionalNumber = additionalError;
    } else if (cleanAdditional && cleanAdditional === String(renewalCustomerPhone || '').trim()) {
      errors.additionalNumber = t('customer.additionalNumberSameAsPhone');
    }
    if (!String(loanAmount).trim() || Number(loanAmount) <= 0) {
      errors.loanAmount = t('customer.enterLoanAmount');
    }
    if (!String(loanPeriod).trim() || Number(loanPeriod) <= 0) {
      errors.loanPeriod = t('customer.loanPeriodRequired');
    }
    if (String(aathayamAmount).trim() === '') {
      errors.aathayamAmount = t('customer.aathayamRequired');
    } else if (Number.isNaN(parseFloat(aathayamAmount)) || parseFloat(aathayamAmount) < 0) {
      errors.aathayamAmount = t('customer.amountInvalidNonNegative');
    } else if (exceedsAmountLimit(aathayamAmount, loanAmount)) {
      errors.aathayamAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
    }
    if (String(magimaiAmount).trim() === '') {
      errors.magimaiAmount = t('customer.magimaiRequired');
    } else if (Number.isNaN(parseFloat(magimaiAmount)) || parseFloat(magimaiAmount) < 0) {
      errors.magimaiAmount = t('customer.amountInvalidNonNegative');
    } else if (exceedsAmountLimit(magimaiAmount, loanAmount)) {
      errors.magimaiAmount = t('validation.amountExceed', { max: formatCurrency(loanAmount) });
    }
    if (isWeeklyLoanType && !renewalDay) errors.renewalDay = t('customer.registerDay');
    setRenewalErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmitRenewal = async () => {
    if (!guardAttendanceGatedEntry(t)) return;
    if (!validateRenewalForm()) return;
    const customerId = renewalCollection?.customerId;
    if (!customerId) {
      showError(t('common.error'), t('customer.noCustomerFound'));
      return;
    }

    setRenewalSubmitting(true);
    try {
      const cleanCustomerPhone = String(renewalCustomerPhone || '').trim();
      const cleanAdditionalPhone = String(renewalAdditionalPhone || '').trim();
      const payload = {
        customer_id: Number(customerId),
        customer_phone: cleanCustomerPhone,
        ...(cleanAdditionalPhone ? { additional_customer_phone: cleanAdditionalPhone } : {}),
        loan_amount: Number(loanAmount),
        loan_period: Number(loanPeriod),
        loantype_id: Number(loanTypeId),
        processing_fees: Number(magimaiAmount) || 0,
        intrest_amount: Number(aathayamAmount) || 0,
        registered_day: String(renewalDay || registerDayFilter),
      };
      console.log('💰 IntermediateIncome: renewLoan payload:', JSON.stringify(payload, null, 2));
      await apiServices.loan.renewLoan(payload);
      showSuccess(t('common.success'), t('loan.renewalSubmitted'), [
        { text: t('common.ok'), onPress: closeRenewalForm },
      ]);
    } catch (err) {
      showErrorWithRetry(
        t('common.error'),
        getApiErrorMessage(err, t('loan.failedToProcessRenewal')),
        handleSubmitRenewal,
      );
    } finally {
      setRenewalSubmitting(false);
    }
  };

  const renderItem = ({ item }) => {
    const collection = item instanceof Collection ? item : new Collection(item);
    const displayId = collection.customerNo ?? collection.customerId ?? '—';
    return (
      <TouchableOpacity
        style={[styles.listItem, collection.isPending && styles.listItemPending]}
        onPress={() => handleItemPress(collection)}
        activeOpacity={0.7}
      >
        <View style={styles.collectionCardHeader}>
          <TouchableOpacity
            style={styles.collectionCardPhotoWrap}
            onPress={() => {
              const uri = getImageUrl(collection.customerPhoto);
              if (uri) {
                setPhotoModalUri(uri);
                setPhotoModalVisible(true);
              }
            }}
            activeOpacity={0.8}
          >
            <ProfileImage
              path={collection.customerPhoto}
              style={styles.collectionCardPhoto}
            />
          </TouchableOpacity>
          <View style={styles.collectionCardHeaderBody}>
            <View style={styles.collectionCardNameRow}>
              <Text
                style={[styles.collectionCardNameLine, styles.collectionCardNameLineInline]}
                numberOfLines={2}
              >
                {displayId} - {collection.customerName || '—'}
              </Text>
              {renderActionIcons(collection)}
            </View>
            <View style={styles.headerMetaRow}>
              {collection.loanTypeName ? (
                <View style={styles.loanTypePill}>
                  <Text style={styles.loanTypePillText} numberOfLines={1}>
                    {collection.loanTypeName}
                  </Text>
                </View>
              ) : null}
              {collection.registerDay ? (
                <View style={styles.registerDayPill}>
                  <Text style={styles.registerDayPillText} numberOfLines={1}>
                    {collection.registerDay}
                  </Text>
                </View>
              ) : null}
              <Text style={styles.headerMetaText} numberOfLines={1}>
                {t('customer.loanAmount')}: {formatCurrencyOrDash(collection.loanAmount)}
              </Text>
              <Text style={styles.headerMetaText} numberOfLines={1}>
                {String(t('loan.interestAmount')).trim()}: {formatCurrencyOrDash(collection.intrestAmount)}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.itemDivider} />
        <View style={styles.amountFooter}>
          <View style={styles.date}>
            <Text style={styles.amountChipLabel}>{t('common.collectionDate')}</Text>
            <Text style={styles.amountChipValue} numberOfLines={1}>
              {collection.formatDate(collection.collection_date)}
            </Text>
          </View>
          {/* <View style={[styles.date, styles.date]}>
            <Text style={styles.amountChipLabel}>{t('common.collectedDate')}</Text>
            <Text
              style={[styles.amountChipValue, styles.amountChipBalanceValue]}
              numberOfLines={1}
            >
              {collection.formatDate(collection.collected_date)}
            </Text>
          </View> */}
        </View>
        <View style={styles.amountFooter}>
          <View style={styles.amountChip}>
            <Text style={styles.amountChipLabel}>{t('loan.paid')}</Text>
            <Text style={styles.amountChipValue} numberOfLines={1}>
              {collection.getFormattedAmountPaid()}
            </Text>
          </View>
          <View style={[styles.amountChip, styles.amountChipBalance]}>
            <Text style={styles.amountChipLabel}>{t('loan.balance')}</Text>
            <Text
              style={[styles.amountChipValue, styles.amountChipBalanceValue]}
              numberOfLines={1}
            >
              {collection.getFormattedBalanceAmount()}
            </Text>
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  if (showRenewalForm) {
    return (
      <SafeAreaView style={styles.container} edges={['left', 'right', 'bottom']}>
        <StatusBar style="light" backgroundColor={COLORS.statusBar} />
        <Header
          title={t('intermediateIncome.renewalTitle')}
          showBackButton
          onBackPress={closeRenewalForm}
        />
        <KeyboardAwareScrollView
          style={styles.renewalScroll}
          contentContainerStyle={styles.renewalContent}
          keyboardShouldPersistTaps="handled"
          enableOnAndroid
        >
          {renewalCollection ? (
            <Text style={styles.renewalCustomer}>
              {renewalCollection.customerNo} - {renewalCollection.customerName}
            </Text>
          ) : null}
          <FormPicker
            label={t('customer.loanType')}
            value={loanTypeId}
            onValueChange={(value) => {
              setLoanTypeId(value);
              const matched = findLoanTypeOption(loanTypeOptions, value);
              const nextPeriod = matched?.loanPeriod || '';
              setLoanPeriod(nextPeriod);
              const nextPeriodDisabled = Boolean(nextPeriod);
              setIsLoanPeriodDisabled(nextPeriodDisabled);
              setRenewalErrors((prev) => ({
                ...prev,
                ...(prev.loanTypeId ? { loanTypeId: null } : {}),
                ...(nextPeriod && prev.loanPeriod ? { loanPeriod: null } : {}),
              }));
              if (navOpenedRef.current === 'loanType') {
                navOpenedRef.current = null;
                setTimeout(
                  () => (nextPeriodDisabled ? renewalCustomerPhoneRef : loanPeriodRef).current?.focus(),
                  300
                );
              }
            }}
            items={loanTypeOptions}
            placeholder={loanTypesLoading ? t('customer.loadingLoanTypes') : t('customer.selectLoanType')}
            loading={loanTypesLoading}
            error={renewalErrors.loanTypeId}
            editable={!isLoanTypeDisabled}
            required
            visible={loanTypePickerOpen}
            onVisibleChange={(open) => {
              setLoanTypePickerOpen(open);
              if (!open && navOpenedRef.current === 'loanType' && !loanTypeId) {
                navOpenedRef.current = null;
              }
            }}
          />
          <Input
            ref={loanPeriodRef}
            label={`${t('customer.loanPeriod')} (${periodUnit})`}
            value={loanPeriod}
            onChangeText={(text) => {
              setLoanPeriod(text);
              if (renewalErrors.loanPeriod && parseInt(text, 10) > 0) {
                setRenewalErrors((prev) => ({ ...prev, loanPeriod: null }));
              }
            }}
            placeholder={t('customer.enterLoanPeriod')}
            keyboardType="numeric"
            error={renewalErrors.loanPeriod}
            disabled={isLoanPeriodDisabled}
            required
            returnKeyType="next"
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => renewalCustomerPhoneRef.current?.focus()}
          />
          <Input
            ref={renewalCustomerPhoneRef}
            label={t('customer.customerPhone')}
            value={renewalCustomerPhone}
            onChangeText={handleRenewalPhoneChange(setRenewalCustomerPhone, 'customerPhone')}
            placeholder={language === 'en' ? '10 digit mobile number' : '10 இலக்க மொபைல் எண்ணை'}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={10}
            error={renewalErrors.customerPhone}
            required
            returnKeyType="next"
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => renewalAdditionalPhoneRef.current?.focus()}
          />
          <Input
            ref={renewalAdditionalPhoneRef}
            label={t('customer.additionalNumber')}
            value={renewalAdditionalPhone}
            onChangeText={handleRenewalPhoneChange(setRenewalAdditionalPhone, 'additionalNumber')}
            placeholder={language === 'en' ? '10 digit mobile number (optional)' : '10 இலக்க கூடுதல் எண் (விருப்பத்தேர்வு)'}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={10}
            error={renewalErrors.additionalNumber}
            returnKeyType="next"
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => loanAmountRef.current?.focus()}
          />
          <Input
            ref={loanAmountRef}
            label={t('customer.loanAmount')}
            value={loanAmount}
            onChangeText={handleRenewalLoanAmountChange}
            placeholder={t('customer.enterLoanAmount')}
            keyboardType="number-pad"
            error={renewalErrors.loanAmount}
            required
            returnKeyType="next"
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => aathayamRef.current?.focus()}
          />
          <Input
            ref={aathayamRef}
            label={t('customer.aathayam')}
            value={aathayamAmount}
            onChangeText={handleRenewalFeeChange(setAathayamAmount, 'aathayamAmount')}
            placeholder={language === 'en' ? 'Enter amount' : t('collection.enterAmount')}
            keyboardType="number-pad"
            error={renewalErrors.aathayamAmount}
            required
            returnKeyType="next"
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => magimaiRef.current?.focus()}
          />
          <Input
            ref={magimaiRef}
            label={t('customer.magimai')}
            value={magimaiAmount}
            onChangeText={handleRenewalFeeChange(setMagimaiAmount, 'magimaiAmount')}
            placeholder={language === 'en' ? 'Enter amount' : t('collection.enterAmount')}
            keyboardType="number-pad"
            error={renewalErrors.magimaiAmount}
            required
            returnKeyType={isWeeklyLoanType ? 'next' : 'done'}
            blurOnSubmit={false}
            submitBehavior="submit"
            onSubmitEditing={() => {
              if (isWeeklyLoanType) {
                if (renewalDay) {
                  Keyboard.dismiss();
                  return;
                }
                Keyboard.dismiss();
                navOpenedRef.current = 'renewalDay';
                setRenewalDayPickerOpen(true);
                return;
              }
              Keyboard.dismiss();
            }}
          />
          {isWeeklyLoanType ? (
            <FormPicker
              label={t('customer.registerDay')}
              value={renewalDay}
              onValueChange={(value) => {
                setRenewalDay(value);
                if (renewalErrors.renewalDay && value) {
                  setRenewalErrors((prev) => ({ ...prev, renewalDay: null }));
                }
                navOpenedRef.current = null;
              }}
              items={registerDayOptions}
              placeholder={t('customer.registerDay')}
              error={renewalErrors.renewalDay}
              fitSheetToContent
              editable={false}
              required
            />
          ) : null}
        </KeyboardAwareScrollView>
        <View style={styles.renewalFooter}>
          <TouchableOpacity
            style={[styles.submitButton, renewalSubmitting && styles.submitButtonDisabled]}
            onPress={handleSubmitRenewal}
            disabled={renewalSubmitting}
          >
            <Text style={styles.submitButtonText}>
              {renewalSubmitting ? t('common.loading') : t('loan.processRenewal')}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['left', 'right', 'bottom']}>
      <StatusBar style="light" backgroundColor={COLORS.statusBar} />
      <Header
        title={t('intermediateIncome.title')}
        showBackButton
        onBackPress={() => safeGoBack(navigation)}
        rightComponent={
          <HeaderDayFilter
            value={registerDayFilter}
            onValueChange={setRegisterDayFilter}
            options={registerDayOptions}
          />
        }
      />

      <View style={styles.searchSection}>
        <SearchByInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          searchBy={searchBy}
          onSearchByChange={setSearchBy}
          onSubmitEditing={() => Keyboard.dismiss()}
        />
      </View>

      {showListLoader ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.loadingText}>{t('collection.loadingCollections')}</Text>
        </View>
      ) : (
        <FlatList
          style={styles.list}
          data={list}
          keyExtractor={(item, index) => String(item.id ?? index)}
          renderItem={renderItem}
          contentContainerStyle={[
            styles.listContent,
            list.length === 0 && styles.listContentGrow,
          ]}
          showsVerticalScrollIndicator={false}
          onEndReached={loadMore}
          onEndReachedThreshold={0.2}
          ListEmptyComponent={
            loadFailed ? (
              <ListLoadError
                message={loadErrorMessage || t('collection.failedToLoad')}
              />
            ) : (
              <View style={styles.centerContainer}>
                <Text style={styles.emptyText}>{t('collection.noCollections')}</Text>
              </View>
            )
          }
          ListFooterComponent={
            list.length > 0 ? (
              <PaginationListFooter loadingMore={loadingMore} hasNextPage={pagination.hasNextPage} />
            ) : null
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              colors={[COLORS.primary]}
              tintColor={COLORS.primary}
            />
          }
        />
      )}

      <Modal
        visible={photoModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPhotoModalVisible(false)}
      >
        <TouchableOpacity
          style={styles.photoModalBackdrop}
          activeOpacity={1}
          onPress={() => setPhotoModalVisible(false)}
        >
          <View style={styles.photoModalContent}>
            <TouchableOpacity
              style={styles.photoModalClose}
              onPress={() => setPhotoModalVisible(false)}
            >
              <Ionicons name="close-circle" size={36} color={COLORS.white} />
            </TouchableOpacity>
            {photoModalUri ? (
              <ProfileImage
                uri={photoModalUri}
                style={styles.photoModalImage}
                resizeMode="contain"
              />
            ) : null}
          </View>
        </TouchableOpacity>
      </Modal>

      <Modal
        visible={showPaymentModal}
        transparent
        animationType="slide"
        onRequestClose={handleClosePaymentModal}
      >
        <View style={styles.paymentDrawerOverlay}>
          <Pressable style={styles.paymentDrawerDismiss} onPress={handleClosePaymentModal} />
          <View style={[styles.paymentDrawerSheet, { paddingBottom: insets.bottom }]}>
            <View style={styles.centeredModalHeader}>
              <Text style={styles.paymentModalTitle}>{t('collection.submitPayment')}</Text>
              <TouchableOpacity onPress={handleClosePaymentModal} style={styles.closeButton}>
                <Ionicons name="close" size={24} color={COLORS.text.secondary} />
              </TouchableOpacity>
            </View>
            {selectedCollection ? (
              <View style={styles.centeredModalBody}>
                <ScrollView
                  ref={paymentScrollRef}
                  style={styles.centeredModalScrollView}
                  contentContainerStyle={[
                    styles.centeredModalContent,
                    paymentKeyboardHeight > 0 && {
                      paddingBottom: paymentKeyboardHeight,
                    },
                  ]}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="none"
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.customerInfo}>
                    <Text style={styles.customerInfoName}>
                      {selectedCollection.customerNo} - {selectedCollection.customerName}
                    </Text>
                    <Text style={styles.customerInfoBalance}>
                      {t('collection.balanceAmount')}: {selectedCollection.getFormattedBalanceAmount()}
                    </Text>
                  </View>
                  <View style={styles.paymentModeContainer}>
                    <Text style={styles.fieldLabel}>{t('collection.paymentMode')}</Text>
                    <View style={styles.radioButtonContainer}>
                      <TouchableOpacity style={styles.radioButton} onPress={() => setPaymentMode('Cash')}>
                        <View style={styles.radioButtonCircle}>
                          {paymentMode === 'Cash' ? <View style={styles.radioButtonInner} /> : null}
                        </View>
                        <Text style={styles.radioButtonLabel}>{t('common.cash')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.radioButton} onPress={() => setPaymentMode('Online')}>
                        <View style={styles.radioButtonCircle}>
                          {paymentMode === 'Online' ? <View style={styles.radioButtonInner} /> : null}
                        </View>
                        <Text style={styles.radioButtonLabel}>{t('common.online')}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                  <View
                    style={styles.inputFieldContainer}
                    onLayout={(event) => {
                      amountFieldYRef.current = event.nativeEvent.layout.y;
                    }}
                  >
                    <Text style={styles.fieldLabel}>{t('collection.collectedAmount')} *</Text>
                    <View style={styles.voiceFieldRow}>
                      <TextInput
                        ref={collectedAmountRef}
                        style={[styles.inputField, styles.voiceFieldInput, paymentErrors.collectedAmount && styles.inputFieldError]}
                        placeholder={t('collection.enterAmount')}
                        placeholderTextColor={COLORS.text.tertiary}
                        value={collectedAmount}
                        keyboardType="numeric"
                        returnKeyType="next"
                        blurOnSubmit={false}
                        submitBehavior="submit"
                        onFocus={() => {
                          ensurePaymentScrollRoom();
                          scrollPaymentToField(amountFieldYRef.current);
                        }}
                        onSubmitEditing={() => remarksRef.current?.focus()}
                        onChangeText={(text) => {
                          const digitsOnly = text.replace(/[^0-9]/g, '');
                          if (selectedCollection && digitsOnly) {
                            const balanceAmount = parseFloat(selectedCollection.balanceAmount) || 0;
                            const enteredAmount = parseFloat(digitsOnly);
                            const completedCount = parseInt(selectedCollection.completedCount, 10) || 0;
                            const isInitialZeroBalance = balanceAmount === 0 && completedCount === 0;
                            if (!isInitialZeroBalance && !Number.isNaN(enteredAmount) && enteredAmount > balanceAmount) {
                              setCollectedAmount(String(Math.trunc(balanceAmount)));
                              setPaymentErrors((prev) => ({
                                ...prev,
                                collectedAmount: `${t('collection.amountCannotExceed')} (${selectedCollection.getFormattedBalanceAmount()})`,
                              }));
                              return;
                            }
                          }
                          setCollectedAmount(digitsOnly);
                          if (paymentErrors.collectedAmount) {
                            setPaymentErrors((prev) => ({ ...prev, collectedAmount: '' }));
                          }
                        }}
                      />
                      <VoiceMicButton
                        value={collectedAmount}
                        onChangeText={(text) => {
                          const digitsOnly = String(text).replace(/[^0-9]/g, '');
                          if (selectedCollection && digitsOnly) {
                            const balanceAmount = parseFloat(selectedCollection.balanceAmount) || 0;
                            const enteredAmount = parseFloat(digitsOnly);
                            const completedCount = parseInt(selectedCollection.completedCount, 10) || 0;
                            const isInitialZeroBalance = balanceAmount === 0 && completedCount === 0;
                            if (!isInitialZeroBalance && !Number.isNaN(enteredAmount) && enteredAmount > balanceAmount) {
                              setCollectedAmount(String(Math.trunc(balanceAmount)));
                              setPaymentErrors((prev) => ({
                                ...prev,
                                collectedAmount: `${t('collection.amountCannotExceed')} (${selectedCollection.getFormattedBalanceAmount()})`,
                              }));
                              return;
                            }
                          }
                          setCollectedAmount(digitsOnly);
                          if (paymentErrors.collectedAmount) {
                            setPaymentErrors((prev) => ({ ...prev, collectedAmount: '' }));
                          }
                        }}
                      />
                    </View>
                    {paymentErrors.collectedAmount ? (
                      <Text style={styles.errorTextSmall}>{paymentErrors.collectedAmount}</Text>
                    ) : null}
                  </View>
                  <View
                    style={styles.inputFieldContainer}
                    onLayout={(event) => {
                      remarksFieldYRef.current = event.nativeEvent.layout.y;
                    }}
                  >
                    <Text style={styles.fieldLabel}>{t('common.remarks')}</Text>
                    <View style={styles.voiceFieldRow}>
                      <TextInput
                        ref={remarksRef}
                        style={[styles.inputField, styles.textArea, styles.voiceFieldInput]}
                        placeholder={t('collection.enterRemarks')}
                        placeholderTextColor={COLORS.text.tertiary}
                        value={remarks}
                        onChangeText={setRemarks}
                        multiline
                        numberOfLines={3}
                        textAlignVertical="top"
                        returnKeyType="next"
                        blurOnSubmit
                        onFocus={() => {
                          ensurePaymentScrollRoom();
                          scrollPaymentToField(remarksFieldYRef.current);
                        }}
                        onSubmitEditing={() => {
                          remarksRef.current?.blur();
                          paymentScrollRef.current?.scrollToEnd?.({ animated: true });
                        }}
                      />
                      <VoiceMicButton value={remarks} onChangeText={setRemarks} />
                    </View>
                  </View>
                  <AadharImageField
                    aadharPresent={aadharPresent}
                    checking={aadharCheckLoading}
                    checkError={aadharCheckError}
                    value={aadharImage}
                    onChange={(img) => {
                      setAadharImage(img);
                      if (paymentErrors.aadharImage) {
                        setPaymentErrors((prev) => ({ ...prev, aadharImage: '' }));
                      }
                    }}
                    error={paymentErrors.aadharImage}
                    disabled={isSubmitting}
                    required={false}
                  />
                  <View style={styles.submitButtonInScroll}>
                    <TouchableOpacity
                      style={[styles.submitButton, isSubmitting && styles.submitButtonDisabled]}
                      onPress={handleSubmitPayment}
                      disabled={isSubmitting}
                    >
                      <Text style={styles.submitButtonText}>
                        {isSubmitting ? t('common.loading') : t('common.submit')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </ScrollView>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  searchSection: {
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInputWrapper: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8f9fa',
    borderRadius: SIZES.radius,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    height: 44,
  },
  dayFilterWrapper: {
    width: 126,
    flexShrink: 0,
    justifyContent: 'center',
    zIndex: 2,
    elevation: 2,
  },
  dayFilterPicker: {
    marginBottom: 0,
  },
  searchInput: {
    flex: 1,
    fontSize: SIZES.body4,
    color: COLORS.black,
    height: 44,
    paddingVertical: 0,
  },
  searchIcon: {
    marginRight: 6,
  },
  searchLoader: {
    marginLeft: 4,
  },
  clearButton: {
    paddingHorizontal: 4,
  },
  list: {
    flex: 1,
    backgroundColor: '#F4F6F9',
  },
  listContent: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 16,
  },
  listContentGrow: {
    flexGrow: 1,
  },
  listItem: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E6EBF2',
    shadowColor: '#1d3a5f',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
  },
  listItemPending: {
    borderColor: '#F5C400',
    borderWidth: 1.5,
    backgroundColor: '#FFFDF6',
  },
  collectionCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  collectionCardHeaderBody: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  collectionCardPhotoWrap: {
    width: 42,
    height: 42,
    borderRadius: 21,
    overflow: 'hidden',
    marginRight: 10,
    backgroundColor: COLORS.lightGray,
  },
  collectionCardPhoto: {
    width: '100%',
    height: '100%',
  },
  photoPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  collectionCardNameLine: {
    fontSize: SIZES.body2,
    fontWeight: '700',
    color: COLORS.black,
    lineHeight: Math.round((SIZES.body2 || 16) * 1.3),
  },
  collectionCardNameLineInline: {
    flex: 1,
    minWidth: 0,
    marginRight: SIZES.base / 2,
  },
  collectionCardNameRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    width: '100%',
  },
  collectionCardIconsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: SIZES.base / 2,
  },
  collectionCardIconButton: {
    borderRadius: 16,
    backgroundColor: '#E8F3FC',
    alignItems: 'center',
    justifyContent: 'center',
    width: 32,
    height: 32,
  },
  loanTypePill: {
    alignSelf: 'flex-start',
    backgroundColor: '#E8F3FC',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  loanTypePillText: {
    fontSize: SIZES.body5,
    fontWeight: '400',
    color: COLORS.primary,
  },
  registerDayPill: {
    alignSelf: 'flex-start',
    backgroundColor: '#F1F5F9',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  registerDayPillText: {
    fontSize: SIZES.body5,
    fontWeight: '500',
    color: '#475569',
  },
  headerMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  headerMetaText: {
    fontSize: SIZES.body5,
    fontWeight: '600',
    color: '#4B5563',
    flexShrink: 1,
  },
  itemDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E6EBF2',
    marginTop: 8,
    marginBottom: 8,
  },
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
    gap: 12,
  },
  itemRowLast: {
    marginBottom: 0,
  },
  itemMetaLeft: {
    fontSize: SIZES.body4,
    color: '#6B7280',
    flexShrink: 1,
  },
  itemMetaRight: {
    fontSize: SIZES.body3,
    fontWeight: '700',
    color: COLORS.black,
    textAlign: 'right',
    flexShrink: 1,
  },
  amountFooter: {
    flexDirection: 'row',
    gap: 8,
  },
  amountChip: {
    flex: 1,
    backgroundColor: '#F4F6F9',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  date: {
    flex: 1,

    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  amountChipBalance: {
    backgroundColor: '#EAF3FC',
  },
  amountChipLabel: {
    fontSize: SIZES.body5,
    fontWeight: '600',
    color: '#6B7280',
    marginBottom: 2,
  },
  amountChipValue: {
    fontSize: SIZES.body3,
    fontWeight: '700',
    color: COLORS.black,
  },
  amountChipBalanceValue: {
    color: COLORS.primary,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: SIZES.padding * 3,
  },
  loadingText: {
    marginTop: SIZES.base,
    fontSize: SIZES.body2,
    color: COLORS.text.secondary,
  },
  emptyText: {
    fontSize: SIZES.body2,
    color: COLORS.text.tertiary,
    textAlign: 'center',
  },
  photoModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  photoModalContent: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  photoModalClose: {
    position: 'absolute',
    top: 50,
    right: 20,
    zIndex: 1,
  },
  photoModalImage: {
    width: '100%',
    height: '80%',
  },
  paymentDrawerOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  paymentDrawerDismiss: {
    flex: 1,
  },
  paymentDrawerSheet: {
    width: '100%',
    maxHeight: '100%',
    backgroundColor: COLORS.white,
    borderTopLeftRadius: SIZES.radius * 2,
    borderTopRightRadius: SIZES.radius * 2,
    overflow: 'hidden',
  },
  centeredModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SIZES.padding,
    paddingVertical: SIZES.padding,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  closeButton: {
    padding: SIZES.base / 2,
    borderRadius: SIZES.radius,
    backgroundColor: COLORS.lightGray,
  },
  paymentModalTitle: {
    fontSize: SIZES.body1,
    fontWeight: '600',
    color: COLORS.black,
  },
  centeredModalBody: {
    flexGrow: 0,
    flexShrink: 1,
  },
  centeredModalScrollView: {
    flexGrow: 0,
    flexShrink: 1,
  },
  centeredModalContent: {
    paddingHorizontal: SIZES.padding,
    paddingTop: SIZES.padding,
  },
  submitButtonInScroll: {
    marginTop: SIZES.padding,
    marginBottom: SIZES.base,
  },
  customerInfo: {
    backgroundColor: COLORS.lightGray,
    borderRadius: SIZES.radius,
    padding: SIZES.padding,
    marginBottom: SIZES.margin,

  },
  customerInfoName: {
    fontSize: SIZES.body1,
    fontWeight: '600',
    color: COLORS.black,
    marginBottom: SIZES.base / 2,
  },
  customerInfoBalance: {
    fontSize: SIZES.body3,
    color: COLORS.text.secondary,
  },
  paymentModeContainer: {
    marginBottom: SIZES.margin,
  },
  fieldLabel: {
    fontSize: SIZES.body3,
    fontWeight: '500',
    color: COLORS.black,
    marginBottom: SIZES.base,
  },
  radioButtonContainer: {
    flexDirection: 'row',
    gap: SIZES.padding * 2,
  },
  radioButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SIZES.base,
  },
  radioButtonCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioButtonInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.primary,
  },
  radioButtonLabel: {
    fontSize: SIZES.body2,
    color: COLORS.black,
  },
  inputFieldContainer: {
    marginBottom: SIZES.margin,
  },
  inputField: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    paddingHorizontal: SIZES.padding,
    paddingVertical: SIZES.padding,
    fontSize: SIZES.body2,
    color: COLORS.black,
    backgroundColor: COLORS.white,
  },
  voiceFieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  voiceFieldInput: {
    flex: 1,
  },
  inputFieldError: {
    borderColor: COLORS.error || '#FF4444',
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  errorTextSmall: {
    fontSize: SIZES.body4,
    color: COLORS.error || '#FF4444',
    marginTop: SIZES.base / 2,
  },
  submitButton: {
    backgroundColor: COLORS.primary,
    borderRadius: SIZES.radius,
    minHeight: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitButtonDisabled: {
    opacity: 0.7,
  },
  submitButtonText: {
    color: COLORS.white,
    fontSize: SIZES.body2,
    fontWeight: '600',
  },
  renewalScroll: {
    flex: 1,
  },
  renewalContent: {
    padding: SIZES.padding,
  },
  renewalCustomer: {
    fontSize: SIZES.body1,
    fontWeight: '600',
    color: COLORS.black,
    marginBottom: SIZES.padding,
  },
  renewalFooter: {
    padding: SIZES.padding,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
});

export default IntermediateIncomeScreen;
