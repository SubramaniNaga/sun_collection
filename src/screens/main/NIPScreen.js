import { Ionicons } from "@expo/vector-icons";

import { useFocusEffect } from "@react-navigation/native";

import { StatusBar } from "expo-status-bar";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View
} from "react-native";

import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { apiServices } from "../../api/services/apiServices";

import Header from "../../components/common/Header";

import { getImageUrl } from "../../api/apiClient";
import ListLoadError from "../../components/common/ListLoadError";
import PaginationListFooter from "../../components/common/PaginationListFooter";
import ProfileImage from "../../components/common/ProfileImage";
import SearchByInput from "../../components/common/SearchByInput";

import { applyCalendarTimezoneFromResponse } from "../../config/appToggles";
import { COLORS, SIZES } from "../../constants/theme";
import {
  DEBOUNCE_MS_DEFAULT,
  useDebouncedValue,
} from "../../hooks/useDebouncedValue";

import NIPLoan from "../../models/NIPLoan";
import { useLanguage } from "../../store/LanguageContext";

import {
  getApiErrorMessage,
  showError,
  showErrorWithRetry,
  throwIfApiFailed,
} from "../../utils/alertService";
import { guardAttendanceGatedEntry } from "../../utils/attendanceEntryGate";
import { safeGoBack } from "../../utils/navigationHelpers";

import { formatCurrency } from "../../utils/amountFormatters";
import {
  formatDisplayDate,
  getRegisterDayNameFromDate,
} from "../../utils/dateFormatter";
const LIMIT = 20;

const REGISTER_DAY_VALUES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const formatAmountOrDash = (value) => {
  if (value === null || value === undefined || value === "") return "—";

  const n = Number(value);

  if (Number.isNaN(n)) return "—";

  return formatCurrency(value);
};

/** Ordered steps for “one level” font size changes on NIP screen */
const NIP_FONT_LADDER = [
  SIZES.body5,
  SIZES.body4,
  SIZES.body3,
  SIZES.body2,
  SIZES.body1,
  SIZES.h3,
  SIZES.h2,
];

function shiftNipFontSize(baseSize, language) {
  const idx = NIP_FONT_LADDER.indexOf(baseSize);
  if (idx === -1) return baseSize;
  const delta = language === "ta" ? -1 : 1;
  const next = Math.max(0, Math.min(NIP_FONT_LADDER.length - 1, idx + delta));
  return NIP_FONT_LADDER[next];
}

const NIPScreen = ({ navigation }) => {
  const { t, language } = useLanguage();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const styles = useMemo(() => createNipScreenStyles(language), [language]);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchBy, setSearchBy] = useState("customer_no");
  const [registerDayFilter, setRegisterDayFilter] = useState(() =>
    getRegisterDayNameFromDate(),
  );
  const userPickedDayRef = useRef(false);
  const debouncedSearchQuery = useDebouncedValue(
    searchQuery,
    DEBOUNCE_MS_DEFAULT,
  );
  const [loadedQueryKey, setLoadedQueryKey] = useState(null);

  const [headerSearchOpen, setHeaderSearchOpen] = useState(false);
  const [headerDayFilterOpen, setHeaderDayFilterOpen] = useState(false);
  const [dayDropdownAnchor, setDayDropdownAnchor] = useState({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });

  const headerSearchInputRef = useRef(null);
  const calendarIconRef = useRef(null);
  const fetchNIPLoansRef = useRef(async () => { });
  /** Ignore stale responses when switching NIP 1 / NIP 2 quickly. */
  const fetchRequestIdRef = useRef(0);
  const loadMoreLockRef = useRef(false);
  const listContentHeightRef = useRef(0);
  const listContainerHeightRef = useRef(0);

  const [nipTypeTab, setNipTypeTab] = useState(1);
  const [loanTypeTab, setLoanTypeTab] = useState("weekly"); // weekly (1) | daily (2)
  const activeQueryKey = `${nipTypeTab}|${loanTypeTab}|${registerDayFilter}|${searchBy}|${debouncedSearchQuery.trim()}`;

  const [nipList, setNipList] = useState([]);

  const [loading, setLoading] = useState(true);

  const [loadingMore, setLoadingMore] = useState(false);

  const [error, setError] = useState(null);

  const [pagination, setPagination] = useState({
    currentPage: 1,

    hasNextPage: false,

    totalPages: 1,
  });

  const [photoModalVisible, setPhotoModalVisible] = useState(false);

  const [photoModalUri, setPhotoModalUri] = useState(null);

  const [refreshing, setRefreshing] = useState(false);

  const isFirstFocusRef = useRef(true);

  const [nipTabCounts, setNipTabCounts] = useState({ nip1: null, nip2: null });

  useEffect(() => {
    if (!headerSearchOpen) return undefined;
    const timer = setTimeout(() => {
      headerSearchInputRef.current?.focus();
    }, 100);
    return () => clearTimeout(timer);
  }, [headerSearchOpen]);

  const openHeaderSearch = useCallback(() => {
    setHeaderDayFilterOpen(false);
    setHeaderSearchOpen(true);
  }, []);

  const closeHeaderSearch = useCallback(() => {
    Keyboard.dismiss();
    setSearchQuery("");
    setHeaderSearchOpen(false);
  }, []);

  const openHeaderDayFilter = useCallback(() => {
    Keyboard.dismiss();
    requestAnimationFrame(() => {
      if (calendarIconRef.current?.measureInWindow) {
        calendarIconRef.current.measureInWindow((x, y, width, height) => {
          setDayDropdownAnchor({ x, y, width, height });
          setHeaderDayFilterOpen(true);
        });
        return;
      }
      setHeaderDayFilterOpen(true);
    });
  }, []);

  const closeHeaderDayFilter = useCallback(() => {
    setHeaderDayFilterOpen(false);
  }, []);

  const registerDayOptions = useMemo(
    () => [
      { label: t("common.all"), value: "" },
      ...REGISTER_DAY_VALUES.map((value) => ({
        label: t(`customer.${value.toLowerCase()}`),
        value,
      })),
    ],
    [t],
  );

  const handleRegisterDayChange = useCallback(
    (value) => {
      if (value === registerDayFilter) return;
      userPickedDayRef.current = true;
      fetchRequestIdRef.current += 1;
      setNipList([]);
      setError(null);
      setLoading(true);
      setLoadingMore(false);
      setPagination({ currentPage: 1, hasNextPage: false, totalPages: 1 });
      setRegisterDayFilter(value);
    },
    [registerDayFilter],
  );

  const handleLoanTypeTabPress = useCallback(
    (tab) => {
      if (tab === loanTypeTab) return;
      fetchRequestIdRef.current += 1;
      setNipList([]);
      setError(null);
      setLoading(true);
      setLoadingMore(false);
      setPagination({ currentPage: 1, hasNextPage: false, totalPages: 1 });
      setLoanTypeTab(tab);
    },
    [loanTypeTab],
  );

  const handleNipTabChange = useCallback(
    (tab) => {
      if (tab === nipTypeTab) return;
      // Invalidate in-flight NIP 1/2 request so its finally cannot clear the new loader
      fetchRequestIdRef.current += 1;
      setNipList([]);
      setError(null);
      setLoading(true);
      setPagination({ currentPage: 1, hasNextPage: false, totalPages: 1 });
      setNipTypeTab(tab);
    },
    [nipTypeTab],
  );

  const fetchNIPLoans = useCallback(
    async (page = 1, append = false, options = {}) => {
      const { skipFullScreenLoader = false } = options;

      const nipTypeForApi = nipTypeTab === 2 ? "nip2" : "nip1";
      const requestId = ++fetchRequestIdRef.current;

      try {
        if (page === 1 && !append && !skipFullScreenLoader) {
          setLoading(true);
          setError(null);
        } else if (page === 1 && !append && skipFullScreenLoader) {
          setError(null);
        } else {
          setLoadingMore(true);
        }

        const loanTypeIdForApi = loanTypeTab === "daily" ? 2 : 1;
        const trimmedSearch = debouncedSearchQuery.trim();
        const response = await apiServices.loan.getNIPList({
          ...(trimmedSearch ? { [searchBy]: trimmedSearch } : {}),
          page,
          limit: LIMIT,
          nip_type: nipTypeForApi,
          loantype_id: loanTypeIdForApi,
          ...(registerDayFilter ? { register_day: registerDayFilter } : {}),
        });
        if (requestId !== fetchRequestIdRef.current) return;

        throwIfApiFailed(response, t("nip.failedToLoad"));

        const list = Array.isArray(response?.data) ? response.data : [];

        const listForTab = list.filter(
          (row) => String(row.nip_type ?? "").toLowerCase() === nipTypeForApi,
        );

        const pag = response?.pagination || {};
        const toCount = (value) => {
          if (value == null || value === "" || Number.isNaN(Number(value))) {
            return null;
          }
          return Number(value);
        };
        const nip1Count = toCount(response?.nip1_count);
        const nip2Count = toCount(response?.nip2_count);
        if (nip1Count != null || nip2Count != null) {
          setNipTabCounts((prev) => ({
            nip1: nip1Count != null ? nip1Count : prev.nip1,
            nip2: nip2Count != null ? nip2Count : prev.nip2,
          }));
        }

        const nipLoans = NIPLoan.fromApiResponseArray(listForTab);

        setNipList((prev) => (append ? [...prev, ...nipLoans] : nipLoans));

        setPagination({
          currentPage: pag.currentPage ?? page,
          hasNextPage: Boolean(pag.hasNextPage),
          totalPages: pag.totalPages ?? 1,
        });
        if (page === 1) {
          setError(null);
          setLoadedQueryKey(activeQueryKey);
        }
      } catch (err) {
        if (requestId !== fetchRequestIdRef.current) return;
        if (page === 1) {
          const msg = getApiErrorMessage(err, t("nip.failedToLoad"));
          setNipList([]);
          setError(msg);
          setLoadedQueryKey(activeQueryKey);
          showErrorWithRetry(
            t("common.error"),
            msg,
            () => {
              void fetchNIPLoansRef.current?.(1, false);
            },
            { ok: t("common.ok"), retry: t("common.retry") },
          );
        }
      } finally {
        if (requestId === fetchRequestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
          loadMoreLockRef.current = false;
        }
      }
    },
    [activeQueryKey, debouncedSearchQuery, loanTypeTab, nipTypeTab, registerDayFilter, searchBy, t],
  );
  fetchNIPLoansRef.current = fetchNIPLoans;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);

    try {
      await fetchNIPLoans(1, false, { skipFullScreenLoader: true });
    } finally {
      setRefreshing(false);
    }
  }, [fetchNIPLoans]);

  // One call per tab, loan type, day filter, or search. nip1_count and nip2_count come back on that same response.
  useEffect(() => {
    fetchRequestIdRef.current += 1;
    setNipList([]);
    setError(null);
    setLoading(true);
    setLoadingMore(false);
    loadMoreLockRef.current = false;
    setPagination({ currentPage: 1, hasNextPage: false, totalPages: 1 });
    void fetchNIPLoansRef.current(1, false);
  }, [nipTypeTab, loanTypeTab, searchBy, debouncedSearchQuery, registerDayFilter]);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        try {
          const res = await apiServices.app.getVersion({
            skipGlobalLoader: true,
          });
          if (!cancelled) applyCalendarTimezoneFromResponse(res);
        } catch {
          // Fall back to cached server_date or device date
        }
        if (!cancelled && !userPickedDayRef.current) {
          setRegisterDayFilter(getRegisterDayNameFromDate());
        }
      })();
      return () => {
        cancelled = true;
      };
    }, []),
  );

  // Soft refresh when returning to this screen (skip first mount — the effect above handles it).
  useFocusEffect(
    useCallback(() => {
      if (isFirstFocusRef.current) {
        isFirstFocusRef.current = false;
        return;
      }
      fetchNIPLoansRef.current(1, false, { skipFullScreenLoader: true });
    }, []),
  );

  const loadMore = useCallback(() => {
    if (
      loading ||
      loadingMore ||
      loadMoreLockRef.current ||
      !pagination.hasNextPage
    ) {
      return;
    }

    loadMoreLockRef.current = true;
    setLoadingMore(true);
    const nextPage = pagination.currentPage + 1;

    fetchNIPLoans(nextPage, true);
  }, [
    loading,
    loadingMore,
    pagination.hasNextPage,
    pagination.currentPage,
    fetchNIPLoans,
  ]);

  const maybeLoadMoreIfShort = useCallback(() => {
    if (
      loading ||
      loadingMore ||
      !pagination.hasNextPage ||
      listContentHeightRef.current <= 0 ||
      listContainerHeightRef.current <= 0
    ) {
      return;
    }
    if (listContentHeightRef.current <= listContainerHeightRef.current) {
      loadMore();
    }
  }, [loading, loadingMore, pagination.hasNextPage, loadMore]);

  useEffect(() => {
    if (!loading && nipList.length > 0) {
      maybeLoadMoreIfShort();
    }
  }, [loading, nipList.length, pagination.hasNextPage, maybeLoadMoreIfShort]);

  const handleCustomerSelect = (loan) => {
    // List stays visible; block opening collection when account closed / not checked in
    if (!guardAttendanceGatedEntry(t)) return;
    navigation.navigate("NIPCollectionDetails", { loan });
  };

  const handlePhonePress = (phoneNumber) => {
    const phoneUrl = `tel:${phoneNumber}`;

    Linking.openURL(phoneUrl)

      .then((supported) => {
        if (!supported) {
          showError(t("common.error"), t("collection.call"));
        }
      })

      .catch((err) => {
        showError(t("common.error"), t("collection.call"));
      });
  };

  const handleMapPress = (latitude, longitude) => {
    if (!latitude || !longitude) {
      showError(t("common.error"), t("collection.map"));

      return;
    }

    const lat = parseFloat(latitude);

    const lng = parseFloat(longitude);

    if (isNaN(lat) || isNaN(lng)) {
      showError(t("common.error"), t("collection.map"));

      return;
    }

    const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

    const googleMapsAppUrl = `comgooglemaps://?q=${lat},${lng}&center=${lat},${lng}`;

    Linking.canOpenURL(googleMapsAppUrl)

      .then((supported) => {
        if (supported) {
          return Linking.openURL(googleMapsAppUrl);
        } else {
          return Linking.openURL(googleMapsUrl);
        }
      })

      .catch((err) => {
        Linking.openURL(googleMapsUrl).catch((fallbackErr) => {
          showError(t("common.error"), t("collection.map"));
        });
      });
  };

  const getStatusLabel = (loan) => {
    return loan.getStatusLabel();
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return "—";

    try {
      const d = new Date(dateStr);

      return d.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
    } catch {
      return dateStr;
    }
  };

  const openPhotoModal = (imagePath) => {
    const uri = getImageUrl(imagePath);

    if (uri) {
      setPhotoModalUri(uri);

      setPhotoModalVisible(true);
    }
  };

  const renderNIPItem = ({ item }) => {
    const customerName = String(
      item?.customerName ?? item?.customer_name ?? "",
    ).trim();
    const isLongCustomerName = customerName.length > 10;
    return (
      <TouchableOpacity
        style={styles.nipCard}
        onPress={() => handleCustomerSelect(item)}
        activeOpacity={0.7}
      >
        <View style={styles.nipCardHeader}>
          <TouchableOpacity
            style={styles.nipCardPhotoWrap}
            onPress={(e) => {
              e.stopPropagation();

              openPhotoModal(item?.customerPhoto ?? item?.customer_photo);
            }}
            activeOpacity={0.8}
          >
            <ProfileImage
              path={item?.customerPhoto ?? item?.customer_photo}
              style={styles.nipCardPhoto}
            />
          </TouchableOpacity>

          <View style={styles.nipCardHeaderBody}>
            {isLongCustomerName ? (
              <>
                <Text style={styles.nipCardNameLine} numberOfLines={2}>
                  {item?.customerNo ?? item?.customer_no ?? "—"}
                  {" - "}
                  {item?.customerName ?? item?.customer_name ?? "—"}
                </Text>
                <View
                  style={[
                    styles.statusBadge,
                    styles.statusBadgeBelowName,
                    { backgroundColor: "#FEE2E2" },
                  ]}
                >
                  <Text style={[styles.statusText, styles.statusTextRed]}>
                    {getStatusLabel(item)}
                  </Text>
                </View>
              </>
            ) : (
              <View style={styles.nipCardNameRow}>
                <Text
                  style={[styles.nipCardNameLine, styles.nipCardNameLineInline]}
                  numberOfLines={1}
                >
                  {item?.customerNo ?? item?.customer_no ?? "—"}
                  {" - "}
                  {item?.customerName ?? item?.customer_name ?? "—"}
                </Text>
                <View
                  style={[
                    styles.statusBadge,
                    styles.statusBadgeInline,
                    { backgroundColor: "#FEE2E2" },
                  ]}
                >
                  <Text style={[styles.statusText, styles.statusTextRed]}>
                    {getStatusLabel(item)}
                  </Text>
                </View>
              </View>
            )}
            <Text style={styles.headerMetaText} numberOfLines={1}>
              {item?.branchName ?? "—"} - {item?.loanPeriod ?? item?.loan_period ?? "—"}/
              {item?.loanTypeName ?? item?.loan_type_name ?? "—"}
              {(item?.customerRegisteredDay ??
                item?.customer_registered_day ??
                item?.registered_day ??
                item?.register_day)
                ? ` - ${
                    item?.customerRegisteredDay ??
                    item?.customer_registered_day ??
                    item?.registered_day ??
                    item?.register_day
                  }`
                : ""}
            </Text>
          </View>
        </View>

        <View style={styles.nipCardDivider} />

        <View style={styles.detailGrid}>
          {[
            {
              label: t("loan.loanAmount"),
              value: formatCurrency(item?.loanAmount),
              valueStyle: styles.nipCardValueAmount,
            },
            ...((item?.approvedAmount ?? item?.approved_amount) != null &&
            (item?.approvedAmount ?? item?.approved_amount) !== ""
              ? [
                  {
                    label: t("loan.approved"),
                    value: formatCurrency(
                      item?.approvedAmount ?? item?.approved_amount,
                    ),
                  },
                ]
              : []),
            {
              label: t("loan.processingFees"),
              value: formatAmountOrDash(
                item?.processingFees ?? item?.processing_fees,
              ),
            },
            {
              label: t("loan.interestAmount"),
              value: formatAmountOrDash(
                item?.intrestAmount ?? item?.intrest_amount,
              ),
            },
            /* Loan due status row hidden
            {
              label: t("loan.loanDueStatus"),
              value: `${item?.completed_count ?? 0}(${item?.pending_count ?? 0})/${(item?.completed_count ?? 0) + (item?.pending_count ?? 0)}`,
            },
            */
            {
              label: t("nip.amountPaid"),
              value: formatAmountOrDash(
                item?.nipPaidTotal ?? item?.total_amount_paid,
              ),
              valueStyle: styles.nipCardValuePaidTotal,
            },
            ...(item?.balanceAmount != null && item?.balanceAmount !== ""
              ? [
                  {
                    label: t("loan.balanceAmount"),
                    value: formatCurrency(item?.balanceAmount),
                  },
                ]
              : []),
          ].map((field, index, fields) => (
            <View
              key={field.label}
              style={[
                styles.detailCell,
                fields.length % 2 === 1 &&
                index === fields.length - 1 &&
                styles.detailCellFull,
              ]}
            >
              <Text style={styles.nipCardLabel} numberOfLines={1}>
                {field.label}
              </Text>
              <Text
                style={[styles.nipCardValue, field.valueStyle]}
                numberOfLines={2}
              >
                {field.value}
              </Text>
            </View>
          ))}
        </View>

        <View style={styles.nipCardFooter}>
          <Text style={styles.nipCardDate}>
            {t("loan.requested")} {formatDisplayDate(item?.requestedDate)}
          </Text>

          <View style={styles.nipCardFooterIcons}>
            {item?.addressLatitude && item?.addressLongitude && (
              <TouchableOpacity
                style={styles.nipCardIconButton}
                onPress={(e) => {
                  e.stopPropagation();

                  handleMapPress(item.addressLatitude, item.addressLongitude);
                }}
              >
                <Ionicons name="map-outline" size={18} color={COLORS.error} />
              </TouchableOpacity>
            )}

            {item?.customerPhone && (
              <TouchableOpacity
                style={styles.nipCardIconButton}
                onPress={(e) => {
                  e.stopPropagation();

                  handlePhonePress(item.customerPhone);
                }}
              >
                <Ionicons name="call" size={18} color={COLORS.error} />
              </TouchableOpacity>
            )}

            <Ionicons name="chevron-forward" size={18} color={COLORS.error} />
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const renderFooter = () => {
    if (loading || nipList.length === 0) return null;

    return (
      <PaginationListFooter
        loadingMore={loadingMore}
        hasNextPage={pagination.hasNextPage}
      />
    );
  };

  const renderEmpty = () => {
    // Initial load only: show spinner (never skeleton). Pagination = skeleton in footer only.

    if (loading) {
      return (
        <View style={styles.centerWrap}>
          <ActivityIndicator size="large" color={COLORS.primary} />

          <Text style={styles.loadingText}>{t("nip.loadingNIP")}</Text>
        </View>
      );
    }

    if (error) {
      return (
        <ListLoadError message={error} />
      );
    }

    if (debouncedSearchQuery.trim() && nipList.length === 0) {
      return (
        <View style={styles.emptyState}>
          <Ionicons
            name="search-outline"
            size={48}
            color={COLORS.text.tertiary}
          />

          <Text style={styles.emptyStateText}>{t("nip.noSearchMatches")}</Text>

          <Text style={styles.emptyStateSubText}>{t("common.search")}</Text>
        </View>
      );
    }

    return (
      <View style={styles.emptyState}>
        <Ionicons
          name="document-text-outline"
          size={48}
          color={COLORS.text.tertiary}
        />

        <Text style={styles.emptyStateText}>{t("nip.noNIPLoans")}</Text>

        <Text style={styles.emptyStateSubText}>{t("nip.noNIPLoansHint")}</Text>
      </View>
    );
  };

  const isSearchDebouncing =
    searchQuery.trim() !== debouncedSearchQuery.trim();
  const isLoadingData =
    (loading && !refreshing) ||
    isSearchDebouncing ||
    (!refreshing && loadedQueryKey !== activeQueryKey);

  return (
    <SafeAreaView style={styles.container} edges={["left", "right", "bottom"]}>
      <StatusBar style="light" backgroundColor={COLORS.statusBar} />

      <Header
        title={t("nip.title")}
        showBackButton={true}
        onBackPress={() => safeGoBack(navigation)}
        searchExpanded={headerSearchOpen}
        searchExpandedContent={
          headerSearchOpen ? (
            <View style={styles.headerExpandedWithCalendar}>
              <SearchByInput
                inHeader
                value={searchQuery}
                onChangeText={setSearchQuery}
                searchBy={searchBy}
                onSearchByChange={setSearchBy}
                onSubmitEditing={Keyboard.dismiss}
                trailingContent={
                  <TouchableOpacity
                    style={styles.headerSearchCloseBtn}
                    onPress={closeHeaderSearch}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    accessibilityRole="button"
                    accessibilityLabel={t("common.close")}
                  >
                    <Ionicons
                      name="close"
                      size={22}
                      color={COLORS.text.secondary}
                    />
                  </TouchableOpacity>
                }
              />
              <View ref={calendarIconRef} collapsable={false}>
                <TouchableOpacity
                  style={styles.headerSearchIconButton}
                  onPress={openHeaderDayFilter}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={t("customer.registerDay")}
                >
                  <Ionicons name="calendar-outline" size={22} color={COLORS.white} />
                  {Boolean(registerDayFilter) && (
                    <View style={styles.headerFilterActiveDot} />
                  )}
                </TouchableOpacity>
              </View>
            </View>
          ) : null
        }
        rightComponent={
          <View style={styles.headerActionsRow}>
            <TouchableOpacity
              style={styles.headerSearchIconButton}
              onPress={openHeaderSearch}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={t("common.search")}
            >
              <Ionicons name="search-outline" size={24} color={COLORS.white} />
            </TouchableOpacity>
            <View ref={calendarIconRef} collapsable={false}>
              <TouchableOpacity
                style={styles.headerSearchIconButton}
                onPress={openHeaderDayFilter}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t("customer.registerDay")}
              >
                <Ionicons name="calendar-outline" size={22} color={COLORS.white} />
                {Boolean(registerDayFilter) && (
                  <View style={styles.headerFilterActiveDot} />
                )}
              </TouchableOpacity>
            </View>
          </View>
        }
      />

      <View style={styles.topSection}>
        <View style={styles.nipTabsRow}>
          <TouchableOpacity
            style={[styles.nipTab, nipTypeTab === 1 && styles.nipTabActive]}
            onPress={() => handleNipTabChange(1)}
            activeOpacity={0.7}
          >
            <Text
              style={[
                styles.nipTabText,
                nipTypeTab === 1 && styles.nipTabTextActive,
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}
            >
              {t("nip.tabNIP1")}
              {nipTabCounts.nip1 != null ? ` (${nipTabCounts.nip1})` : ""}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.nipTab, nipTypeTab === 2 && styles.nipTabActive]}
            onPress={() => handleNipTabChange(2)}
            activeOpacity={0.7}
          >
            <Text
              style={[
                styles.nipTabText,
                nipTypeTab === 2 && styles.nipTabTextActive,
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}
            >
              {t("nip.tabNIP2")}
              {nipTabCounts.nip2 != null ? ` (${nipTabCounts.nip2})` : ""}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.listWrap}>
        {isLoadingData ? (
          <View style={styles.loadingState}>
            <ActivityIndicator size="large" color={COLORS.primary} />
            <Text style={styles.loadingText}>{t("nip.loadingNIP")}</Text>
          </View>
        ) : (
          <FlatList
            style={styles.nipList}
            data={nipList}
            keyExtractor={(item, index) =>
              `nip-${item?.id != null ? item.id : 'x'}-${index}`
            }
            renderItem={renderNIPItem}
            contentContainerStyle={
              nipList.length === 0
                ? styles.nipListContainerEmpty
                : styles.nipListContainer
            }
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onLayout={(e) => {
              listContainerHeightRef.current = e.nativeEvent.layout.height;
              maybeLoadMoreIfShort();
            }}
            onContentSizeChange={(_, h) => {
              listContentHeightRef.current = h;
              maybeLoadMoreIfShort();
            }}
            onEndReached={loadMore}
            onEndReachedThreshold={0.5}
            ListEmptyComponent={renderEmpty}
            ListFooterComponent={renderFooter}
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
      </View>

      <View style={styles.loanTypeFooter}>
        <Pressable
          style={[
            styles.loanTypeTab,
            loanTypeTab === "weekly" && styles.loanTypeTabActive,
          ]}
          onPress={() => handleLoanTypeTabPress("weekly")}
          android_ripple={{
            color:
              loanTypeTab === "weekly"
                ? "rgba(255,255,255,0.2)"
                : "rgba(0,0,0,0.06)",
          }}
        >
          <View style={styles.loanTypeTabInner}>
            <Text
              style={[
                styles.loanTypeTabText,
                loanTypeTab === "weekly" && styles.loanTypeTabTextActive,
              ]}
            >
              {t("collection.weeklyTab")}
            </Text>
          </View>
        </Pressable>
        <Pressable
          style={[
            styles.loanTypeTab,
            loanTypeTab === "daily" && styles.loanTypeTabActive,
          ]}
          onPress={() => handleLoanTypeTabPress("daily")}
          android_ripple={{
            color:
              loanTypeTab === "daily"
                ? "rgba(255,255,255,0.2)"
                : "rgba(0,0,0,0.06)",
          }}
        >
          <View style={styles.loanTypeTabInner}>
            <Text
              style={[
                styles.loanTypeTabText,
                loanTypeTab === "daily" && styles.loanTypeTabTextActive,
              ]}
            >
              {t("collection.dailyTab")}
            </Text>
          </View>
        </Pressable>
      </View>

      <Modal
        transparent
        animationType="fade"
        visible={headerDayFilterOpen}
        onRequestClose={closeHeaderDayFilter}
        statusBarTranslucent
      >
        <View style={styles.dayDropdownRoot} pointerEvents="box-none">
          <Pressable
            style={styles.dayDropdownDismiss}
            onPress={closeHeaderDayFilter}
          />
          <View
            pointerEvents="auto"
            style={[
              styles.dayDropdownMenu,
              {
                top: Math.max(
                  insets.top + 60,
                  Math.min(
                    dayDropdownAnchor.y +
                    (Platform.OS === "android" ? insets.top : 0) +
                    dayDropdownAnchor.height +
                    6,
                    Math.max(insets.top + 60, windowHeight - 340),
                  ),
                ),
                left: Math.max(
                  8,
                  Math.min(
                    dayDropdownAnchor.x + dayDropdownAnchor.width - 176,
                    windowWidth - 184,
                  ),
                ),
              },
            ]}
          >
            {registerDayOptions.map((option) => {
              const isSelected = registerDayFilter === option.value;
              return (
                <Pressable
                  key={option.value || "all"}
                  onPress={() => {
                    handleRegisterDayChange(option.value);
                    closeHeaderDayFilter();
                  }}
                  style={[
                    styles.dayDropdownOption,
                    isSelected && styles.dayDropdownOptionSelected,
                  ]}
                >
                  <Text
                    style={[
                      styles.dayDropdownOptionText,
                      isSelected && styles.dayDropdownOptionTextSelected,
                    ]}
                    numberOfLines={1}
                  >
                    {option.label}
                  </Text>
                  {isSelected ? (
                    <Ionicons
                      name="checkmark"
                      size={16}
                      color={COLORS.primary}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>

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
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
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
    </SafeAreaView>
  );
};

function createNipScreenStyles(language) {
  const font = (base) => shiftNipFontSize(base, language);

  return StyleSheet.create({
    container: {
      flex: 1,

      backgroundColor: COLORS.background,
    },

    topSection: {
      backgroundColor: COLORS.white,

      borderBottomWidth: 1,

      borderBottomColor: COLORS.border,
    },

    headerExpandedWithCalendar: {
      flexDirection: "row",

      alignItems: "center",
    },

    headerSearchRow: {
      flex: 1,

      minWidth: 0,

      flexDirection: "row",

      flexWrap: "nowrap",

      alignItems: "center",

      backgroundColor: COLORS.white,

      borderRadius: SIZES.radius * 1.25,

      paddingHorizontal: SIZES.base,

      paddingVertical: Platform.OS === "android" ? 2 : 4,

      borderWidth: 1,

      borderColor: "rgba(255,255,255,0.35)",

      minHeight: 36,
    },

    headerSearchIcon: {
      marginRight: SIZES.base / 2,

      flexShrink: 0,
    },

    headerSearchInputWrap: {
      flex: 1,

      minWidth: 0,

      justifyContent: "center",
    },

    headerSearchInput: {
      flexGrow: 1,

      width: "100%",

      minWidth: 0,

      paddingVertical: Platform.OS === "android" ? 4 : 6,

      paddingHorizontal: 0,

      margin: 0,

      color: COLORS.black,

      ...(Platform.OS === "android"
        ? { textAlignVertical: "center", includeFontPadding: false }
        : {}),
    },

    headerSearchInputSized: {
      fontSize: font(SIZES.body3),

      lineHeight: Math.ceil(font(SIZES.body3) * 1.2),

      maxHeight:
        Platform.OS === "android"
          ? Math.max(28, Math.round(font(SIZES.body3) * 2.55))
          : Math.max(32, Math.round(font(SIZES.body3) * 2.75)),
    },

    headerActionsRow: {
      flexDirection: "row",

      alignItems: "center",
    },

    headerFilterActiveDot: {
      position: "absolute",

      top: 7,

      right: 6,

      width: 8,

      height: 8,

      borderRadius: 4,

      backgroundColor: "#FACC15",

      borderWidth: 1,

      borderColor: COLORS.statusBar,
    },

    dayDropdownRoot: {
      flex: 1,
    },

    dayDropdownDismiss: {
      ...StyleSheet.absoluteFillObject,
    },

    dayDropdownMenu: {
      position: "absolute",

      width: 176,

      backgroundColor: COLORS.white,

      borderRadius: SIZES.radius,

      borderWidth: 1,

      borderColor: COLORS.border,

      overflow: "hidden",

      elevation: 8,

      shadowColor: "#000",

      shadowOffset: { width: 0, height: 2 },

      shadowOpacity: 0.18,

      shadowRadius: 6,

      zIndex: 20,
    },

    dayDropdownOption: {
      flexDirection: "row",

      alignItems: "center",

      justifyContent: "space-between",

      paddingHorizontal: 12,

      paddingVertical: 10,

      minHeight: 40,
    },

    dayDropdownOptionSelected: {
      backgroundColor: "rgba(29, 126, 226, 0.06)",
    },

    dayDropdownOptionText: {
      flex: 1,

      fontSize: SIZES.body3,

      color: COLORS.black,

      marginRight: 8,
    },

    dayDropdownOptionTextSelected: {
      fontWeight: "600",

      color: COLORS.primary,
    },

    headerSearchIconButton: {
      width: 40,

      height: 40,

      justifyContent: "center",

      alignItems: "center",
    },

    headerSearchCloseBtn: {
      flexShrink: 0,

      justifyContent: "center",

      alignItems: "center",

      paddingLeft: SIZES.base / 2,

      marginLeft: SIZES.base / 2,
    },

    nipTabsRow: {
      flexDirection: "row",

      alignItems: "center",

      paddingHorizontal: SIZES.padding,

      paddingTop: SIZES.base,

      paddingBottom: SIZES.base,

      gap: SIZES.base * 0.75,
    },

    nipTab: {
      flex: 1,

      height: 45,

      alignItems: "center",

      justifyContent: "center",

      paddingHorizontal: SIZES.base,

      borderRadius: SIZES.radius * 0.75,

      backgroundColor: COLORS.lightGray,

      borderWidth: 1,

      borderColor: COLORS.border,
    },

    nipTabActive: {
      backgroundColor: COLORS.primary,

      borderColor: COLORS.primary,
    },

    nipTabText: {
      fontSize: font(SIZES.body3),

      fontWeight: "600",

      color: COLORS.text.secondary,
    },

    nipTabTextActive: {
      color: COLORS.white,
    },

    skeletonContainer: {
      flex: 1,

      padding: SIZES.padding,
    },

    skeletonWrap: {
      flex: 1,
    },

    listWrap: {
      flex: 1,
      backgroundColor: "#F4F6F9",
    },

    loadingState: {
      flex: 1,
      alignItems: "center",
      justifyContent: "flex-start",
      paddingTop: 72,
      paddingHorizontal: SIZES.padding * 2,
    },

    nipList: {
      flex: 1,
      backgroundColor: "#F4F6F9",
    },

    loanTypeFooter: {
      flexDirection: "row",
      alignItems: "stretch",
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: COLORS.border,
      backgroundColor: COLORS.white,
    },

    loanTypeTab: {
      flex: 1,
      backgroundColor: COLORS.white,
    },

    loanTypeTabActive: {
      backgroundColor: COLORS.primary,
      marginTop: -StyleSheet.hairlineWidth,
    },

    loanTypeTabInner: {
      minHeight: 56,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: SIZES.base,
    },

    loanTypeTabText: {
      fontSize: font(SIZES.body2),
      fontWeight: "600",
      color: COLORS.text.secondary,
    },

    loanTypeTabTextActive: {
      color: COLORS.white,
    },

    nipListContainer: {
      paddingHorizontal: 12,
      paddingTop: 10,
      paddingBottom: SIZES.padding,
    },

    nipListContainerEmpty: {
      flexGrow: 1,
    },

    nipCard: {
      backgroundColor: COLORS.white,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 10,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: "#F3D0D0",
      borderLeftWidth: 3,
      borderLeftColor: COLORS.error,
      shadowColor: "#1d3a5f",
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.05,
      shadowRadius: 4,
      elevation: 1,
    },

    nipCardHeader: {
      flexDirection: "row",

      alignItems: "center",
    },

    nipCardHeaderBody: {
      flex: 1,

      flexDirection: "column",

      justifyContent: "center",

      paddingRight: SIZES.base * 0.25,
    },

    nipCardDivider: {
      height: StyleSheet.hairlineWidth,

      backgroundColor: COLORS.gray,

      marginVertical: SIZES.base * 0.75,
    },

    nipCardNameLine: {
      fontSize: font(SIZES.body3),
      fontWeight: "700",
      color: COLORS.black,
      marginBottom: 0,
      lineHeight: Math.round(font(SIZES.body3) * 1.3),
    },
    nipCardNameLineInline: {
      marginBottom: 0,
      flex: 1,
      marginRight: SIZES.base * 0.75,
    },
    nipCardNameRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    headerMetaText: {
      marginTop: 2,
      fontSize: font(SIZES.body5),
      fontWeight: "600",
      color: "#4B5563",
    },

    nipCardPhotoWrap: {
      width: 42,
      height: 42,
      borderRadius: 21,
      overflow: "hidden",
      marginRight: 10,
      backgroundColor: COLORS.lightGray,
    },

    nipCardPhoto: {
      width: "100%",

      height: "100%",
    },

    nipCardPhotoPlaceholder: {
      width: "100%",

      height: "100%",

      backgroundColor: COLORS.lightGray,

      alignItems: "center",

      justifyContent: "center",
    },

    statusBadge: {
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: 999,
    },

    statusBadgeBelowName: {
      alignSelf: "flex-start",
    },
    statusBadgeInline: {
      alignSelf: "center",
    },

    statusText: {
      fontSize: font(SIZES.body5),
      fontWeight: "600",
      color: COLORS.white,
    },

    statusTextRed: {
      color: COLORS.error,
    },

    detailGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
      rowGap: 8,
    },
    detailCell: {
      width: "48%",
      backgroundColor: "#F7F9FC",
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    detailCellFull: {
      width: "100%",
    },
    nipCardLabel: {
      fontSize: font(SIZES.body5) - 1,
      fontWeight: "600",
      color: "#6B7280",
      marginBottom: 1,
    },
    nipCardValue: {
      fontSize: font(SIZES.body4),
      fontWeight: "700",
      color: COLORS.black,
    },
    nipCardValueAmount: {
      color: COLORS.error,
    },
    nipCardValuePaidTotal: {
      color: COLORS.primary,
    },

    nipCardFooter: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginTop: 10,
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: "#E6EBF2",
    },

    nipCardDate: {
      fontSize: font(SIZES.body5),
      color: COLORS.text.tertiary,
    },

    nipCardFooterIcons: {
      flexDirection: "row",

      alignItems: "center",

      gap: SIZES.base,
    },

    nipCardIconButton: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: "#FEE2E2",
      alignItems: "center",
      justifyContent: "center",
    },

    footerLoader: {
      paddingVertical: SIZES.margin,
    },

    centerWrap: {
      flexGrow: 1,
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: SIZES.padding * 2,
      minHeight: 280,
    },

    loadingText: {
      marginTop: SIZES.margin,
      fontSize: font(SIZES.body2),
      color: COLORS.text.secondary,
      textAlign: "center",
    },

    emptyState: {
      flexGrow: 1,
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: SIZES.padding * 2,
      minHeight: 280,
    },

    emptyStateText: {
      fontSize: font(SIZES.body1),

      fontWeight: "600",

      color: COLORS.text.secondary,

      marginTop: SIZES.margin,

      textAlign: "center",
    },

    emptyStateSubText: {
      fontSize: font(SIZES.body3),

      color: COLORS.text.tertiary,

      marginTop: SIZES.base,

      textAlign: "center",
    },

    retryButton: {
      marginTop: SIZES.margin,

      paddingHorizontal: SIZES.padding * 1.5,

      paddingVertical: SIZES.base,

      backgroundColor: COLORS.primary,

      borderRadius: SIZES.radius,
    },

    retryButtonText: {
      color: COLORS.white,

      fontSize: font(SIZES.body2),

      fontWeight: "600",
    },

    photoModalBackdrop: {
      flex: 1,

      backgroundColor: "rgba(0,0,0,0.85)",

      justifyContent: "center",

      alignItems: "center",
    },

    photoModalContent: {
      width: "100%",

      height: "100%",

      justifyContent: "center",

      alignItems: "center",
    },

    photoModalClose: {
      position: "absolute",

      top: 50,

      right: 20,

      zIndex: 1,
    },

    photoModalImage: {
      width: "100%",

      height: "80%",
    },
  });
}

export default NIPScreen;
