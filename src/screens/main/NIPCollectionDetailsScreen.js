import { Ionicons } from "@expo/vector-icons";
import * as Location from "expo-location";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { getImageUrl } from "../../api/apiClient";
import { apiServices } from "../../api/services/apiServices";
import AadharImageField from "../../components/common/AadharImageField";
import Header from "../../components/common/Header";
import ProfileImage from "../../components/common/ProfileImage";
import VoiceMicButton from "../../components/common/VoiceMicButton";
import { COLORS, SIZES } from "../../constants/theme";
import { useLanguage } from "../../store/LanguageContext";
import {
  buildPaymentFormDataWithAadhar,
  useAadharCheck,
} from "../../utils/aadharCollectionHelper";
import {
  getApiErrorMessage,
  showError,
  showErrorWithRetry,
  showSuccess,
  throwIfApiFailed,
} from "../../utils/alertService";
import {
  formatAmountPlain,
  formatCurrency,
} from "../../utils/amountFormatters";
import { guardAttendanceGatedEntry } from "../../utils/attendanceEntryGate";
import { formatDisplayDate } from "../../utils/dateFormatter";
import { safeGoBack } from "../../utils/navigationHelpers";

/** Android edge-to-edge often reports 0 bottom inset — reserve space for 3-button nav bar */
const ANDROID_NAV_BAR_HEIGHT = 56;

const getBottomInset = (insets) =>
  Platform.OS === "android"
    ? Math.max(insets.bottom, ANDROID_NAV_BAR_HEIGHT)
    : Math.max(insets.bottom, SIZES.base);

const NIPCollectionDetailsScreen = ({ navigation, route }) => {
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const bottomInset = getBottomInset(insets);
  const submitBarReservedHeight = 52 + SIZES.padding + bottomInset + SIZES.base;
  const { loan } = route.params || {};
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [photoModalVisible, setPhotoModalVisible] = useState(false);
  const [photoModalUri, setPhotoModalUri] = useState(null);
  const [currentLocation, setCurrentLocation] = useState(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [amountError, setAmountError] = useState("");
  const [aadharError, setAadharError] = useState("");
  const {
    aadharPresent,
    aadharCheckLoading,
    aadharCheckError,
    aadharImage,
    setAadharImage,
    checkAadharStatus,
  } = useAadharCheck();

  // Form state
  const [formData, setFormData] = useState({
    nip_date: new Date().toISOString().split("T")[0], // Current date in YYYY-MM-DD format
    amount_paid: "",
    balance_amount: formatAmountPlain(loan?.balanceAmount) || "0",
    notes: "",
    payment_type: "cash", // Default to cash
  });
  const amountPaidRef = useRef(null);
  const notesRef = useRef(null);

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (event) => {
      setKeyboardHeight(event?.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardHeight(0));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const paymentTypes = [
    { key: "cash", label: t("nip.cash"), icon: "cash-outline" },
    { key: "online", label: t("nip.online"), icon: "globe-outline" },
  ];

  useEffect(() => {
    // Set initial balance amount from loan data
    if (loan?.balanceAmount) {
      setFormData((prev) => ({
        ...prev,
        balance_amount: formatAmountPlain(loan.balanceAmount) || "0",
      }));
    }
  }, [loan]);

  // Block screen if account closed (closing_status) or attendance gate fails
  useEffect(() => {
    if (!guardAttendanceGatedEntry(t)) {
      safeGoBack(navigation);
    }
  }, [navigation, t]);

  // Check loan details Aadhar presence when NIP collection form opens
  useEffect(() => {
    const loanId = loan?.id ?? loan?.loanId;
    setAadharError("");
    // void checkAadharStatus(loanId);
    void checkAadharStatus(loanId, {
      type: "collection",
      customerId: loan?.customerId ?? loan?.customer_id,
    });
  }, [loan?.id, loan?.loanId, loan?.customerId, loan?.customer_id, checkAadharStatus]);

  const getCurrentLocation = async () => {
    try {
      setLocationLoading(true);

      // Request location permission
      let { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert(
          t("nip.permissionDenied"),
          t("nip.locationPermissionDenied"),
        );
        return null;
      }

      // Get current location
      let location = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });

      const { latitude, longitude } = location.coords;
      setCurrentLocation({ latitude, longitude });

      console.log("Current location captured:", { latitude, longitude });
      return { latitude, longitude };
    } catch (error) {
      showError(
        "Location Error",
        "Failed to capture current location. Please try again.",
      );
      return null;
    } finally {
      setLocationLoading(false);
    }
  };

  const handleInputChange = (field, value) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  /** Clamp entered NIP amount paid to balance_amount when exceeded, matching Collection/Edai Varavu. */
  const handleAmountPaidChange = (value) => {
    const digitsOnly = String(value ?? "").replace(/[^0-9]/g, "");
    const balanceAmount = parseFloat(formData.balance_amount) || 0;

    if (digitsOnly) {
      const enteredAmount = parseFloat(digitsOnly);
      if (!Number.isNaN(enteredAmount) && enteredAmount > balanceAmount) {
        handleInputChange("amount_paid", formatAmountPlain(balanceAmount) || "0");
        setAmountError(
          `${t("collection.amountCannotExceed")} (${formatCurrency(balanceAmount)})`,
        );
        return;
      }
    }

    handleInputChange("amount_paid", digitsOnly);
    if (amountError) setAmountError("");
  };

  useEffect(() => {
    if (!aadharError) return;
    if (!aadharCheckLoading && !aadharCheckError && (aadharPresent === true || Boolean(aadharImage))) {
      setAadharError("");
    }
  }, [aadharError, aadharCheckLoading, aadharCheckError, aadharPresent, aadharImage]);

  const handlePaymentTypeSelect = (type) => {
    setFormData((prev) => ({
      ...prev,
      payment_type: type,
    }));
  };

  const isFormComplete = useMemo(() => {
    const amount = parseFloat(formData.amount_paid);
    const balanceAmount = parseFloat(formData.balance_amount) || 0;
    const aadharSatisfied =
      !aadharCheckLoading &&
      !aadharCheckError &&
      (aadharPresent === true || (aadharPresent === false && Boolean(aadharImage)));
    return (
      Boolean(formData.nip_date) &&
      !Number.isNaN(amount) &&
      amount > 0 &&
      amount <= balanceAmount &&
      Boolean(formData.payment_type) &&
      aadharSatisfied
    );
  }, [formData, aadharCheckLoading, aadharCheckError, aadharPresent, aadharImage]);

  const renderRequiredLabel = (label) => (
    <Text style={styles.formLabel}>
      {label}
      <Text style={styles.requiredMark}> *</Text>
    </Text>
  );

  const validateForm = () => {
    const amount = parseFloat(formData.amount_paid);
    const balanceAmount = parseFloat(formData.balance_amount) || 0;
    if (!formData.amount_paid || Number.isNaN(amount) || amount <= 0) {
      showError("Validation Error", "Please enter a valid amount paid");
      return false;
    }

    if (amount > balanceAmount) {
      const msg = `${t("collection.collectedAmountExceed")} (${formatCurrency(balanceAmount)})`;
      setAmountError(msg);
      showError("Validation Error", msg);
      return false;
    }

    if (aadharCheckLoading) {
      return false;
    }

    if (aadharCheckError) {
      showError(t("common.error"), aadharCheckError);
      return false;
    }

    if (aadharPresent === false && !aadharImage) {
      setAadharError(t("customer.imageRequired"));
      showError(t("common.error"), t("customer.imageRequired"));
      return false;
    }

    return true;
  };

  const handleSubmit = async () => {
    if (!guardAttendanceGatedEntry(t)) return;
    if (!validateForm()) return;

    try {
      setSubmitting(true);

      // Get current location
      const location = await getCurrentLocation();
      if (!location) {
        setSubmitting(false);
        return;
      }

      // Prepare payload
      const payload = {
        loan_id: loan?.id,
        customer_id: loan?.customerId,
        nip_date: formData.nip_date,
        amount_paid: parseFloat(formData.amount_paid),
        balance_amount: parseFloat(formData.balance_amount),
        notes: formData.notes,
        payment_type: formData.payment_type,
        latitude: location.latitude,
        longitude: location.longitude,
        status: 1, // Default status
      };

      const requestBody =
        aadharPresent === false
          ? buildPaymentFormDataWithAadhar(payload, aadharImage)
          : payload;

      console.log("Submitting NIP collection:", payload);

      const response = await apiServices.loan.createNIPCollection(requestBody);
      throwIfApiFailed(response, t("nip.failedToSubmit"));

      showSuccess(t("common.success"), response?.message || t("nip.createdSuccess"));
      safeGoBack(navigation);
    } catch (error) {
      showErrorWithRetry(
        t("common.error"),
        getApiErrorMessage(error, t("nip.failedToSubmit")),
        handleSubmit,
      );
    } finally {
      setSubmitting(false);
    }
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

  const renderCustomerInfo = () => (
    <View style={styles.customerInfoCard}>
      <View style={styles.customerHeader}>
        <TouchableOpacity
          style={styles.customerPhotoWrap}
          onPress={() =>
            openPhotoModal(loan?.customerPhoto ?? loan?.customer_photo)
          }
          activeOpacity={0.8}
        >
          <ProfileImage
            path={loan?.customerPhoto ?? loan?.customer_photo}
            style={styles.customerPhoto}
          />
        </TouchableOpacity>
        <View style={styles.customerDetails}>
          <View style={styles.customerNameRow}>
            <Text style={styles.customerName} numberOfLines={1}>
              {loan?.customerName ?? loan?.customer_name ?? "Unknown Customer"}
            </Text>
            {Boolean(
              loan?.customerRegisteredDay ?? loan?.customer_registered_day,
            ) && (
                <View style={styles.registeredDayBadge}>
                  <Text style={styles.registeredDayText} numberOfLines={1}>
                    {loan?.customerRegisteredDay ?? loan?.customer_registered_day}
                  </Text>
                </View>
              )}
          </View>
          <Text style={styles.customerId}>
            ID:{" "}
            {loan?.customerId ?? loan?.customer_no ?? loan?.customer_id ?? "—"}
          </Text>
          {loan?.customerPhone && (
            <Text style={styles.customerPhone}>{loan.customerPhone}</Text>
          )}
        </View>
      </View>
    </View>
  );

  const renderLoanInfo = () => (
    <View style={styles.loanInfoCard}>
      <Text style={styles.cardTitle}>{t("nip.loanDetails")}</Text>

      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{t("loan.loanAmount")}</Text>
        <Text style={styles.infoValue}>{formatCurrency(loan?.loanAmount)}</Text>
      </View>

      {(() => {
        const aathayam = loan?.intrestAmount ?? loan?.intrest_amount;
        if (aathayam != null && aathayam !== "") {
          return (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>{t("loan.interestAmount")}</Text>
              <Text style={styles.infoValue}>
                {formatCurrency(aathayam)}
              </Text>
            </View>
          );
        }
        return null;
      })()}

      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{t("loan.balanceAmount")}</Text>
        <Text style={styles.infoValueAmount}>
          {formatCurrency(loan?.balanceAmount)}
        </Text>
      </View>

      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{t("nip.amountPaid")}</Text>
        <Text style={styles.infoValueAmount}>
          {formatCurrency(loan?.nipPaidTotal ?? loan?.total_amount_paid ?? 0)}
        </Text>
      </View>

      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{t("loan.loanPeriod")}</Text>
        <Text style={styles.infoValue}>
          {loan?.loanPeriod ?? loan?.loan_period ?? "—"}{" "}
          {loan?.loanTypeName ?? loan?.loan_type_name ?? t("loan.months")}
        </Text>
      </View>

      <View style={styles.infoRow}>
        <Text style={styles.infoLabel}>{t("loan.branch")}</Text>
        <Text style={styles.infoValue}>
          {loan?.branchName || loan?.branch || "—"}
        </Text>
      </View>

      <View style={[styles.infoRow, styles.infoRowLast]}>
        <Text style={styles.infoLabel}>{t("loan.requestedDate")}</Text>
        <Text style={styles.infoValue}>
          {formatDisplayDate(loan?.requestedDate ?? loan?.requested_date)}
        </Text>
      </View>
    </View>
  );

  const renderCollectionForm = () => (
    <View style={styles.formCard}>
      <Text style={styles.cardTitle}>{t("nip.collectionDetails")}</Text>

      {/* NIP Date & Balance Amount (single row) */}
      <View style={styles.formDoubleRow}>
        <View style={styles.formDoubleCol}>
          {renderRequiredLabel(t("nip.nipDate"))}
          <View style={styles.dateInput}>
            <Ionicons
              name="calendar-outline"
              size={16}
              color={COLORS.text.tertiary}
            />
            <Text style={styles.dateText} numberOfLines={1}>
              {formatDate(formData.nip_date)}
            </Text>
          </View>
        </View>

        <View style={styles.formDoubleCol}>
          <Text style={styles.formLabel} numberOfLines={1}>
            {t("nip.balanceAmount")}
          </Text>
          <View style={styles.balanceInput}>
            <Ionicons name="wallet-outline" size={16} color={COLORS.error} />
            <Text style={styles.balanceText} numberOfLines={1}>
              {formatCurrency(formData.balance_amount)}
            </Text>
          </View>
        </View>
      </View>

      {/* Payment Type */}
      <View style={styles.formRow}>
        {renderRequiredLabel(t("nip.paymentType"))}
        <View style={styles.radioButtonContainer}>
          {paymentTypes.map((type) => {
            const isSelected = formData.payment_type === type.key;
            return (
              <TouchableOpacity
                key={type.key}
                style={styles.radioButton}
                onPress={() => handlePaymentTypeSelect(type.key)}
                activeOpacity={0.75}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
              >
                <View style={styles.radioButtonCircle}>
                  {isSelected ? <View style={styles.radioButtonInner} /> : null}
                </View>
                <Text style={styles.radioButtonLabel}>{type.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Notes (Optional) */}
      <View style={styles.formRow}>
        <Text style={styles.formLabel}>{t("nip.notes")}</Text>
        <View style={styles.voiceFieldRow}>
          <TextInput
            ref={notesRef}
            style={[
              styles.textInput,
              styles.notesInput,
              styles.voiceFieldInput,
            ]}
            placeholder={t("nip.enterNotes")}
            placeholderTextColor={COLORS.text.tertiary}
            value={formData.notes}
            onChangeText={(value) => handleInputChange("notes", value)}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            returnKeyType="done"
            blurOnSubmit
            onSubmitEditing={Keyboard.dismiss}
          />
          <VoiceMicButton
            value={formData.notes}
            onChangeText={(value) => handleInputChange("notes", value)}
          />
        </View>
      </View>

      {/* Amount Paid */}
      <View style={styles.formRow}>
        {renderRequiredLabel(t("nip.amountPaid"))}
        <View style={styles.voiceFieldRow}>
          <TextInput
            ref={amountPaidRef}
            style={[styles.textInput, styles.voiceFieldInput]}
            placeholder={t("nip.enterAmountPaid")}
            placeholderTextColor={COLORS.text.tertiary}
            value={formData.amount_paid}
            onChangeText={handleAmountPaidChange}
            keyboardType="numeric"
            returnKeyType="done"
            blurOnSubmit
            onSubmitEditing={Keyboard.dismiss}
          />
          <VoiceMicButton
            value={formData.amount_paid}
            onChangeText={handleAmountPaidChange}
          />
        </View>
        {amountError ? (
          <Text style={styles.errorTextSmall}>{amountError}</Text>
        ) : null}
      </View>

      <AadharImageField
        aadharPresent={aadharPresent}
        checking={aadharCheckLoading}
        checkError={aadharCheckError}
        value={aadharImage}
        onChange={(img) => {
          setAadharImage(img);
          if (aadharError) setAadharError("");
        }}
        error={aadharError}
        disabled={submitting}
      />

      {/* Location Status */}
      {/* <View style={styles.formRow}>
        <Text style={styles.formLabel}>Location</Text>
        <View style={styles.locationStatus}>
          {currentLocation ? (
            <View style={styles.locationCaptured}>
              <Ionicons name="location-outline" size={16} color={COLORS.success} />
              <Text style={styles.locationText}>Location captured</Text>
            </View>
          ) : (
            <View style={styles.locationPending}>
              <Ionicons name="location-outline" size={16} color={COLORS.text.tertiary} />
              <Text style={styles.locationText}>Will be captured on submit</Text>
            </View>
          )}
        </View>
      </View> */}
    </View>
  );

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" backgroundColor={COLORS.statusBar} />
        <Header
          title={t("nip.collectionTitle")}
          showBackButton={true}
          onBackPress={() => safeGoBack(navigation)}
        />
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.loadingText}>{t("nip.loadingLoanDetails")}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style="light" backgroundColor={COLORS.statusBar} />

      <Header
        title={t("nip.collectionTitle")}
        showBackButton={true}
        onBackPress={() => safeGoBack(navigation)}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={[
          styles.keyboardContainer,
          !isFormComplete && keyboardHeight === 0 && { marginBottom: bottomInset },
        ]}
      >
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[
            styles.scrollContent,
            isFormComplete
              ? { paddingBottom: submitBarReservedHeight }
              : styles.scrollContentNoSubmit,
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {renderCustomerInfo()}
          {renderLoanInfo()}
          {renderCollectionForm()}
        </ScrollView>
      </KeyboardAvoidingView>

      {isFormComplete ? (
        <View
          style={[styles.fixedBottomContainer, { paddingBottom: bottomInset }]}
        >
          <TouchableOpacity
            style={[
              styles.submitButton,
              submitting && styles.submitButtonDisabled,
            ]}
            onPress={handleSubmit}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <>
                <Ionicons
                  name="checkmark-circle-outline"
                  size={18}
                  color={COLORS.white}
                />
                <Text style={styles.submitButtonText}>
                  {t("nip.submitCollection")}
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      ) : null}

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
              <Image
                source={{ uri: photoModalUri }}
                style={styles.photoModalImage}
                resizeMode="contain"
              />
            ) : null}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  keyboardContainer: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: SIZES.padding,
  },
  scrollContentNoSubmit: {
    paddingBottom: SIZES.padding,
  },
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    marginTop: SIZES.margin,
    fontSize: SIZES.body2,
    color: COLORS.text.secondary,
  },

  customerInfoCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radius,
    padding: SIZES.base * 1.25,
    marginBottom: SIZES.base * 1.25,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 3.84,
    elevation: 3,
  },
  customerHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  customerPhotoWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    overflow: "hidden",
    marginRight: SIZES.base,
  },
  customerPhoto: {
    width: "100%",
    height: "100%",
  },
  customerPhotoPlaceholder: {
    width: "100%",
    height: "100%",
    backgroundColor: COLORS.lightGray,
    alignItems: "center",
    justifyContent: "center",
  },
  customerDetails: {
    flex: 1,
  },
  customerNameRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 2,
  },
  customerName: {
    flex: 1,
    minWidth: 0,
    fontSize: SIZES.body1,
    fontWeight: "600",
    color: COLORS.text.primary,
  },
  registeredDayBadge: {
    flexShrink: 0,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: "#E8F3FC",
  },
  registeredDayText: {
    fontSize: SIZES.body5,
    fontWeight: "600",
    color: COLORS.primary,
  },
  customerId: {
    fontSize: SIZES.body4,
    color: COLORS.text.secondary,
    marginBottom: 1,
  },
  customerPhone: {
    fontSize: SIZES.body4,
    color: COLORS.primary,
  },
  loanInfoCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radius,
    padding: SIZES.base * 1.25,
    marginBottom: SIZES.base * 1.25,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 3.84,
    elevation: 3,
  },
  formCard: {
    backgroundColor: COLORS.white,
    borderRadius: SIZES.radius,
    padding: SIZES.base * 1.25,
    marginBottom: SIZES.base * 1.25,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 3.84,
    elevation: 3,
  },
  cardTitle: {
    fontSize: SIZES.body1,
    fontWeight: "600",
    color: COLORS.black,
    marginBottom: SIZES.base * 1.5,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  infoRowLast: {
    marginBottom: 0,
  },
  infoLabel: {
    fontSize: SIZES.body4,
    color: COLORS.text.tertiary,
    flex: 1,
  },
  infoValue: {
    fontSize: SIZES.body4,
    fontWeight: "500",
    color: COLORS.text.secondary,
    flex: 1,
    textAlign: "right",
  },
  infoValueAmount: {
    fontSize: SIZES.body3,
    fontWeight: "600",
    color: COLORS.error,
    flex: 1,
    textAlign: "right",
  },
  formRow: {
    marginBottom: SIZES.base * 1.25,
  },
  formDoubleRow: {
    flexDirection: "row",
    gap: SIZES.base,
    marginBottom: SIZES.base * 1.25,
  },
  formDoubleCol: {
    flex: 1,
    minWidth: 0,
  },
  formLabel: {
    fontSize: SIZES.body3,
    fontWeight: "500",
    color: COLORS.black,
    marginBottom: 6,
  },
  requiredMark: {
    color: COLORS.error,
    fontWeight: "600",
  },
  voiceFieldRow: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  voiceFieldInput: {
    flex: 1,
  },
  errorTextSmall: {
    fontSize: SIZES.body4,
    color: COLORS.error,
    marginTop: 4,
  },
  textInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    paddingHorizontal: SIZES.base * 1.25,
    paddingVertical: SIZES.base * 1.25,
    fontSize: SIZES.body3,
    color: COLORS.black,
    backgroundColor: COLORS.white,
  },
  notesInput: {
    height: 80,
  },
  dateInput: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    paddingHorizontal: SIZES.base * 1.25,
    paddingVertical: SIZES.base * 1.25,
    backgroundColor: COLORS.lightGray,
  },
  dateText: {
    marginLeft: SIZES.base * 0.75,
    fontSize: SIZES.body3,
    color: COLORS.black,
  },
  balanceInput: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    paddingHorizontal: SIZES.base * 1.25,
    paddingVertical: SIZES.base * 1.25,
    backgroundColor: COLORS.lightGray,
  },
  balanceText: {
    marginLeft: SIZES.base * 0.75,
    fontSize: SIZES.body3,
    fontWeight: "600",
    color: COLORS.error,
  },
  radioButtonContainer: {
    flexDirection: "row",
    gap: SIZES.padding * 2,
    paddingVertical: 4,
  },
  radioButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: SIZES.base,
  },
  radioButtonCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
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
  locationStatus: {
    flexDirection: "row",
    alignItems: "center",
  },
  locationCaptured: {
    flexDirection: "row",
    alignItems: "center",
  },
  locationPending: {
    flexDirection: "row",
    alignItems: "center",
  },
  locationText: {
    marginLeft: SIZES.base * 0.5,
    fontSize: SIZES.body4,
    color: COLORS.text.secondary,
  },
  fixedBottomContainer: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: COLORS.white,
    paddingHorizontal: SIZES.padding,
    paddingTop: SIZES.padding,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    zIndex: 10,
    elevation: 12,
  },
  submitButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.primary,
    borderRadius: SIZES.radius,
    paddingVertical: SIZES.base,
    paddingHorizontal: SIZES.padding,
    minHeight: 52,
  },
  submitButtonDisabled: {
    backgroundColor: COLORS.text.tertiary,
  },
  submitButtonText: {
    marginLeft: SIZES.base * 0.5,
    fontSize: SIZES.body2,
    fontWeight: "600",
    color: COLORS.white,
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

export default NIPCollectionDetailsScreen;
