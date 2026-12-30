import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { Platform } from "react-native";
import {
  ATTENDANCE,
  applyAttendanceFromResponse,
  isAttendanceCheckedIn,
} from "../../config/appToggles";
import { APP_VERSION } from "../../constants/appVersion";
import { handleDelayProximityFromLocationResponse } from "../../utils/collectionOverlay";
import { recordCrashlyticsError } from "../../utils/crashlytics";
import { getServerDateTimeISO } from "../../utils/dateFormatter";
import { getDeviceId } from "../../utils/deviceId";
import {
  buildImageFilePart,
  validateFormDataFiles,
} from "../../utils/formDataHelper";
import { notifyLocationSendResult } from "../../utils/locationTrackingNotifications";
import { registerForPushNotificationsAsync } from "../../utils/notifications";
import { clearSession } from "../../utils/sessionManager";
import apiClient from "../apiClient";
import { getClientHeaders } from "../clientHeaders";
import ENDPOINTS from "../endpoints";

const unpaidCollectionsInflight = new Map();

const isFormDataPayload = (payload) =>
  typeof FormData !== "undefined" && payload instanceof FormData;

const isSocketResetFailure = (nativeMessage, elapsedMs) => {
  if (elapsedMs < 3000) return true;
  return /EOFException|Broken pipe|Stream Closed|Connection reset|reset by peer|unexpected end of stream|ECONNRESET|EPIPE/i.test(
    String(nativeMessage || ""),
  );
};

const sendMultipartOnce = (method, fullUrl, path, formData, headers, timeoutMs) =>
  new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const xhr = new XMLHttpRequest();
    xhr.open(method, fullUrl);
    xhr.timeout = timeoutMs;

    Object.entries(headers).forEach(([key, value]) => {
      if (value != null && value !== "") {
        xhr.setRequestHeader(key, String(value));
      }
    });

    xhr.onload = () => {
      const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = {};
        }
      }
      console.log(
        `📥 API RESPONSE [${method}][multipart]`,
        path,
        "| Status:",
        xhr.status,
        "| Data:",
        JSON.stringify(data, null, 2),
      );
      if (xhr.status < 200 || xhr.status >= 300) {
        const err = new Error(data?.message || `HTTP ${xhr.status}`);
        err.response = { status: xhr.status, data };
        if (xhr.status >= 500) {
          recordCrashlyticsError(err, `MultipartServerError:${xhr.status}`, {
            method,
            path,
            status: xhr.status,
          });
        }
        reject(err);
        return;
      }
      resolve(data);
    };

    xhr.onerror = () => {
      const elapsedMs = Date.now() - startedAt;
      const nativeDetail =
        (typeof xhr.responseText === "string" && xhr.responseText.trim()) ||
        (typeof xhr.response === "string" && xhr.response.trim()) ||
        "Network request failed";
      const err = new Error("Network request failed");
      err.nativeDetail = nativeDetail;
      err.elapsedMs = elapsedMs;
      err.isSocketReset =
        xhr.status === 0 && isSocketResetFailure(nativeDetail, elapsedMs);
      reject(err);
    };

    xhr.ontimeout = () => {
      const err = new Error("Network request timed out");
      err.name = "AbortError";
      err.elapsedMs = Date.now() - startedAt;
      reject(err);
    };

    xhr.send(formData);
  });

/**
 * Send a multipart FormData request using XMLHttpRequest (without setting Content-Type so
 * RN generates the multipart boundary). Validates local file attachments beforehand, surfaces
 * native OkHttp failure reasons, and retries once when a stale keep-alive socket drops.
 */
const serializeFormDataForLog = (formData) => {
  const result = {};
  const recordEntry = (key, value) => {
    const formatted =
      value != null &&
      typeof value === "object" &&
      "uri" in value &&
      "name" in value
        ? {
            file: true,
            name: value.name,
            type: value.type || "n/a",
            uri:
              typeof value.uri === "string"
                ? `${value.uri.substring(0, 70)}${value.uri.length > 70 ? "..." : ""}`
                : value.uri,
          }
        : value;
    if (key in result) {
      result[key] = Array.isArray(result[key])
        ? [...result[key], formatted]
        : [result[key], formatted];
    } else {
      result[key] = formatted;
    }
  };

  if (typeof formData?.forEach === "function") {
    formData.forEach((value, key) => recordEntry(key, value));
  } else if (Array.isArray(formData?._parts)) {
    formData._parts.forEach(([key, value]) => recordEntry(key, value));
  }
  return result;
};

const sendFormDataRequest = async (method, path, formData, timeoutMs = 30000) => {
  await validateFormDataFiles(formData);

  const baseURL = apiClient.defaults?.baseURL || "";
  const fullUrl = `${baseURL}${path}`;
  const token = await AsyncStorage.getItem("authToken");
  const headers = {
    Accept: "application/json",
    "X-Client": "mobile",
    "X-Platform": Platform.OS,
    "X-App-Version": String(APP_VERSION),
    ...(token && { Authorization: `Bearer ${token}` }),
  };

  console.log(`📤 API REQUEST [${method}][multipart]`, fullUrl);

  try {
    return await sendMultipartOnce(method, fullUrl, path, formData, headers, timeoutMs);
  } catch (error) {
    if (error?.isSocketReset) {
      if (__DEV__) {
        console.warn(
          `⚠️ [multipart] Stale socket / stream failure on ${method} ${path} after ${error.elapsedMs}ms (${error.nativeDetail}). Retrying on fresh connection...`,
        );
      }
      try {
        return await sendMultipartOnce(method, fullUrl, path, formData, headers, timeoutMs);
      } catch (retryError) {
        if (!retryError?.response) {
          recordCrashlyticsError(retryError, "MultipartNetworkErrorAfterRetry", {
            method,
            path,
            native_detail: retryError?.nativeDetail || retryError?.message || "",
            elapsed_ms: retryError?.elapsedMs ?? 0,
            is_timeout: retryError?.name === "AbortError",
          });
        }
        throw retryError;
      }
    }

    if (!error?.response) {
      if (__DEV__) {
        console.warn(
          `⚠️ [multipart] Network failure on ${method} ${path}: ${error?.nativeDetail || error?.message}`,
        );
      }
      recordCrashlyticsError(error, "MultipartNetworkError", {
        method,
        path,
        native_detail: error?.nativeDetail || error?.message || "",
        elapsed_ms: error?.elapsedMs ?? 0,
        is_timeout: error?.name === "AbortError",
      });
    }
    throw error;
  }
};

// Helper function to read and format line_id and branch_id for API calls
const getLineAndBranchIds = async () => {
  try {
    const branchId = await AsyncStorage.getItem("user_branch_id");
    const lineIdsJson = await AsyncStorage.getItem("user_line_ids");

    let lineIds = ["1"]; // Default fallback
    if (lineIdsJson) {
      try {
        const parsed = JSON.parse(lineIdsJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          lineIds = parsed;
        }
      } catch (parseError) {
        console.warn("Failed to parse line_ids JSON:", parseError);
        // Fallback to old single value
        const oldLineId = await AsyncStorage.getItem("lineId");
        if (oldLineId) {
          lineIds = [oldLineId];
        }
      }
    } else {
      // Fallback to old single value
      const oldLineId = await AsyncStorage.getItem("lineId");
      if (oldLineId) {
        lineIds = [oldLineId];
      }
    }

    return {
      branchId: branchId || "1",
      lineIds: lineIds || ["1"],
      lineIdsString: lineIds.join(","), // For query params: "1,2,3"
    };
  } catch (error) {
    if (__DEV__) console.warn("Error reading line/branch IDs:", error);
    return {
      branchId: "1",
      lineIds: ["1"],
      lineIdsString: "1",
    };
  }
};

export const apiServices = {
  // Authentication Services
  auth: {
    login: async (credentials) => {
      try {
        // Get device ID for API call (Expo-compatible)
        const deviceString = await getDeviceId();

        // Prepare request payload
        const requestPayload = {
          phone: credentials.phone,
          password: credentials.password,
          device_id: deviceString,
          // device_id: "12345678"
        };

        // Add language to payload if provided
        if (credentials.language) {
          requestPayload.language = credentials.language;
        }

        let firebaseToken =
          credentials.firebase_token ||
          credentials.firebaseToken ||
          (await AsyncStorage.getItem("fcmToken"));

        if (!firebaseToken) {
          firebaseToken = await registerForPushNotificationsAsync();
          if (firebaseToken) {
            await AsyncStorage.setItem("fcmToken", firebaseToken);
          }
        }

        if (firebaseToken) {
          requestPayload.firebase_token = firebaseToken;
        }

        const clientHeaders = await getClientHeaders();
        console.log(
          "🔔 AUTH LOGIN - Firebase token:",
          firebaseToken || "NOT AVAILABLE",
        );
        console.log(
          "🔑 AUTH LOGIN - client headers:",
          JSON.stringify(clientHeaders),
        );
        console.log(
          "🔑 AUTH LOGIN - Request Payload:",
          JSON.stringify(requestPayload, null, 2),
        );

        // Real API call
        const response = await apiClient.post(
          ENDPOINTS.AUTH.LOGIN,
          requestPayload,
          { headers: clientHeaders },
        );

        console.log(
          "🔑 AUTH LOGIN - Raw Response:",
          JSON.stringify(response, null, 2),
        );
        console.log(
          "🔑 AUTH LOGIN - Response Data:",
          JSON.stringify(response.data, null, 2),
        );

        // Check for device conflict in successful response (code 600)
        if (response.data?.code === 600) {
          console.log("🔄 Device conflict detected in successful response");
          // Create an error object to throw for device conflict
          const conflictError = new Error(
            response.data?.message || "Device conflict detected",
          );
          conflictError.response = {
            status: response.status,
            data: response.data,
          };
          throw conflictError;
        }

        const { token, data } = response.data;

        console.log(
          "🔑 AUTH LOGIN - Extracted Token:",
          token ? "TOKEN_RECEIVED" : "NO_TOKEN",
        );
        console.log(
          "🔑 AUTH LOGIN - Extracted User Data:",
          JSON.stringify(data, null, 2),
        );

        if (token && data) {
          // Store token and user data in AsyncStorage
          await AsyncStorage.setItem("authToken", token);
          await AsyncStorage.setItem("userData", JSON.stringify(data));

          // Store language preference if provided in response or request
          const languagePreference =
            data.language || data.lang || credentials.language;
          if (languagePreference) {
            await AsyncStorage.setItem("@app_language", languagePreference);
            console.log(
              "🔑 AUTH LOGIN - Language preference stored:",
              languagePreference,
            );
          }

          // Parse and store line_id and branch_id from login response
          let parsedLineIds = ["1"]; // Default fallback
          let branchIdToStore = "1"; // Default fallback

          try {
            // Parse line_id - it's a JSON stringified array like "[\"1\"]" or "[\"1\",\"2\",\"3\"]"
            if (data.line_id != null && data.line_id !== "") {
              if (typeof data.line_id === "string") {
                const parsed = JSON.parse(data.line_id);
                if (Array.isArray(parsed) && parsed.length > 0) {
                  parsedLineIds = parsed;
                } else {
                  parsedLineIds = [data.line_id]; // Fallback to single value if parsing fails
                }
              } else if (Array.isArray(data.line_id)) {
                parsedLineIds = data.line_id;
              } else {
                parsedLineIds = [String(data.line_id)];
              }
            }

            // Handle branch_id - can be null or a value
            if (data.branch_id != null && data.branch_id !== "") {
              branchIdToStore = String(data.branch_id);
            }
          } catch (error) {
            console.warn(
              "🔑 AUTH LOGIN - Error parsing line_id/branch_id:",
              error,
            );
            // Use defaults if parsing fails
            parsedLineIds = ["1"];
            branchIdToStore = "1";
          }

          // Store the parsed line_id array and branch_id
          await AsyncStorage.setItem(
            "user_line_ids",
            JSON.stringify(parsedLineIds),
          );
          await AsyncStorage.setItem("user_branch_id", branchIdToStore);

          // Also store as single values for backward compatibility
          await AsyncStorage.setItem("lineId", parsedLineIds[0]); // First line_id for compatibility
          await AsyncStorage.setItem("branchId", branchIdToStore);

          // Store additional fields individually for easy access in API calls
          await AsyncStorage.setItem("userId", data.id?.toString() || "");
          await AsyncStorage.setItem("userName", data.name || "");
          await AsyncStorage.setItem("userPhone", data.phone || "");
          await AsyncStorage.setItem("userRole", data.role || "");
          await AsyncStorage.setItem(
            "userRoleId",
            data.roleid?.toString() || "",
          );
          await AsyncStorage.setItem("userDevice", data.device || "");

          // Store loan_type for CustomerWithLoanScreen
          // loan_period is intentionally NOT stored here — it is read from the
          // dashboard response (/frontcash/dashboard/today) and stored from HomeScreen.
          await AsyncStorage.setItem(
            "loanType",
            data.loan_type?.toString() || "",
          );

          console.log("🔑 AUTH LOGIN - All auth data stored successfully");
        }

        const loginResult = {
          user: data,
          token: token,
          data: data,
          isMock: false,
        };

        console.log(
          "🔑 AUTH LOGIN - Final Result:",
          JSON.stringify(loginResult, null, 2),
        );
        return loginResult;
      } catch (error) {
        if (__DEV__)
          console.warn(
            "🔑 AUTH LOGIN - Error Details:",
            JSON.stringify(error, null, 2),
          );
        if (__DEV__)
          console.warn("🔑 AUTH LOGIN - Error Message:", error.message);
        if (__DEV__)
          console.warn(
            "🔑 AUTH LOGIN - Error Response:",
            JSON.stringify(error.response?.data, null, 2),
          );
        if (__DEV__)
          console.warn("🔑 AUTH LOGIN - Error Status:", error.response?.status);
        throw error;
      }
    },

    changeDevice: async (mobileNo, deviceId, token = null) => {
      try {
        console.log("🔄 CHANGE DEVICE - Request:", {
          mobileNo,
          deviceId,
          hasToken: !!token,
        });

        // Prepare headers with authorization if token is provided
        const headers = {
          "Content-Type": "application/json",
        };

        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const response = await apiClient.post(
          ENDPOINTS.AUTH.CHANGE_DEVICE,
          {
            mobile_no: mobileNo,
            deviceId: deviceId,
          },
          { headers },
        );

        console.log("🔄 CHANGE DEVICE - Response:", response.data);
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("🔄 CHANGE DEVICE - Error:", error);
        throw error;
      }
    },

    logout: async () => {
      try {
        const {
          teardownLocationTrackingOnLogout,
        } = require("../../utils/locationTracker");
        await teardownLocationTrackingOnLogout();
        await clearSession();
        return { success: true };
      } catch (error) {
        if (__DEV__) console.warn("Logout error:", error);
        throw error;
      }
    },

    getCurrentUser: async () => {
      try {
        const userData = await AsyncStorage.getItem("userData");
        const token = await AsyncStorage.getItem("authToken");

        if (userData && token) {
          return {
            user: JSON.parse(userData),
            token: token,
            isAuthenticated: true,
          };
        }

        return {
          user: null,
          token: null,
          isAuthenticated: false,
        };
      } catch (error) {
        if (__DEV__) console.warn("Get current user error:", error);
        return {
          user: null,
          token: null,
          isAuthenticated: false,
        };
      }
    },

    refreshToken: async () => {
      try {
        console.log(
          "🔐 API: refreshToken - POST",
          ENDPOINTS.AUTH.REFRESH_TOKEN,
        );
        const response = await apiClient.post(ENDPOINTS.AUTH.REFRESH_TOKEN);
        console.log("🔐 API: refreshToken - Response success");
        const { token } = response.data;

        if (token) {
          await AsyncStorage.setItem("authToken", token);
        }

        return token;
      } catch (error) {
        if (__DEV__) console.warn("Refresh token error:", error);
        throw error;
      }
    },

    /**
     * Change password for the logged-in user.
     * Body keys expected by backend: current_password, new_password, userid, device_id
     */
    changePassword: async ({
      currentPassword,
      newPassword,
      userid,
      device_id,
    }) => {
      const storedDeviceId = await AsyncStorage.getItem("deviceId");
      const resolvedDeviceId =
        (device_id != null && String(device_id).trim()) ||
        (storedDeviceId && String(storedDeviceId).trim()) ||
        (await getDeviceId());

      const body = {
        current_password: currentPassword,
        new_password: newPassword,
        userid: String(userid),
        device_id: String(resolvedDeviceId),
      };
      console.log(
        "🔐 API: changePassword - POST",
        ENDPOINTS.AUTH.CHANGE_PASSWORD,
        "| userid:",
        body.userid,
        "| device_id:",
        body.device_id,
      );
      const response = await apiClient.post(
        ENDPOINTS.AUTH.CHANGE_PASSWORD,
        body,
        {
          skipGlobalLoader: true,
        },
      );
      return response.data;
    },
  },

  // Customer Services
  customer: {
    createCustomer: async (formData) => {
      try {
        console.log(
          "👤 API: createCustomer - POST",
          ENDPOINTS.CUSTOMER.CREATE,
        );
        return await sendFormDataRequest(
          "POST",
          ENDPOINTS.CUSTOMER.CREATE,
          formData,
          60000,
        );
      } catch (error) {
        if (__DEV__) console.warn("Create customer error:", error);
        throw error;
      }
    },

    createCustomerWithLoan: async (formData) => {
      try {
        const lineId = await AsyncStorage.getItem("lineId");
        const branchId = await AsyncStorage.getItem("branchId");

        const lineIdNum =
          lineId != null && lineId !== ""
            ? Number(lineId) || parseInt(String(lineId), 10) || 1
            : 1;
        const branchIdNum =
          branchId != null && branchId !== ""
            ? Number(branchId) || parseInt(String(branchId), 10) || 1
            : 1;
        // Match POST /customer/with-loan multipart (do not clone FormData — RN file parts break when re-built via .entries())
        formData.append("branch_id", String(branchIdNum));
        formData.append("line_id", String(lineIdNum));

        console.log(
          "👤 API: createCustomerWithLoan - POST",
          ENDPOINTS.CUSTOMER.CREATE_WITH_LOAN,
          "| payload:",
          JSON.stringify(serializeFormDataForLog(formData), null, 2),
        );

        const path = ENDPOINTS.CUSTOMER.CREATE_WITH_LOAN;
        const data = await sendFormDataRequest("POST", path, formData, 60000);
        console.log(
          "👤 createCustomerWithLoan - response data:",
          JSON.stringify(data, null, 2),
        );
        return data;
      } catch (error) {
        if (__DEV__) console.warn("Create customer with loan error:", error);
        if (__DEV__)
          console.warn(
            "Create customer with loan - error.message:",
            error?.message,
          );
        if (error.name === "AbortError") {
          if (__DEV__)
            console.warn("Create customer with loan - request timed out");
        }
        throw error;
      }
    },

    getCustomers: async () => {
      try {
        console.log("👤 API: getCustomers - GET", ENDPOINTS.CUSTOMER.LIST);
        const response = await apiClient.get(ENDPOINTS.CUSTOMER.LIST);
        console.log(
          "👤 API: getCustomers - Response count:",
          response.data?.length ?? response.data?.data?.length ?? "N/A",
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get customers error:", error);
        throw error;
      }
    },

    searchCustomer: async (search, lineId, filters = {}) => {
      try {
        if (!lineId) {
          const stored = await AsyncStorage.getItem("lineId");
          lineId = stored;
        }
        const params = { line_id: lineId };
        const customerNo =
          filters.customer_no != null ? String(filters.customer_no).trim() : "";
        const customerName =
          filters.customer_name != null
            ? String(filters.customer_name).trim()
            : "";
        const customerPhone =
          filters.customer_phone != null
            ? String(filters.customer_phone).trim()
            : "";
        const searchTerm = search != null ? String(search).trim() : "";
        if (customerNo) params.customer_no = customerNo;
        if (customerName) params.customer_name = customerName;
        if (customerPhone) params.customer_phone = customerPhone;
        if (!customerNo && !customerName && !customerPhone && searchTerm) {
          params.search = searchTerm;
        }
        const loanType =
          filters.loan_type != null
            ? String(filters.loan_type).trim().toLowerCase()
            : "";
        const registerDay =
          filters.register_day != null
            ? String(filters.register_day).trim()
            : "";
        if (loanType) params.loan_type = loanType;
        if (registerDay) params.register_day = registerDay;
        console.log(
          "👤 API: searchCustomer - GET",
          ENDPOINTS.CUSTOMER.SEARCH,
          "| params:",
          params,
        );
        const response = await apiClient.get(ENDPOINTS.CUSTOMER.SEARCH, {
          params,
        });
        console.log(
          "👤 API: searchCustomer - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Search customer error:", error);
        throw error;
      }
    },

    getCustomerById: async (customerId) => {
      try {
        console.log(
          "👤 API: getCustomerById - GET",
          ENDPOINTS.CUSTOMER.DETAILS(customerId),
          "| customerId:",
          customerId,
        );
        const response = await apiClient.get(
          ENDPOINTS.CUSTOMER.DETAILS(customerId),
        );
        console.log("👤 API: getCustomerById - Response received");
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get customer by ID error:", error);
        throw error;
      }
    },

    updateCustomer: async (customerId, formData) => {
      try {
        const path = ENDPOINTS.CUSTOMER.UPDATE(customerId);
        console.log(
          "👤 API: updateCustomer - PUT",
          path,
          "| customerId:",
          customerId,
        );
        if (isFormDataPayload(formData)) {
          return await sendFormDataRequest("PUT", path, formData, 60000);
        }
        const response = await apiClient.put(path, formData);
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Update customer error:", error);
        throw error;
      }
    },

    deleteCustomer: async (customerId) => {
      try {
        console.log(
          "👤 API: deleteCustomer - DELETE",
          ENDPOINTS.CUSTOMER.DELETE(customerId),
          "| customerId:",
          customerId,
        );
        const response = await apiClient.delete(
          ENDPOINTS.CUSTOMER.DELETE(customerId),
        );
        console.log("👤 API: deleteCustomer - Response received");
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Delete customer error:", error);
        throw error;
      }
    },
  },

  // Loan Services
  loan: {
    getLoanList: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();

        if (!branchId || !lineIdsString) {
          throw new Error(
            "Branch ID or Line ID not found. Please log in again.",
          );
        }
        const {
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
          approval_status = "",
          loan_status = "",
          register_day = "",
          page = 1,
          limit = 10,
        } = params;
        const registerDay =
          register_day != null ? String(register_day).trim() : "";
        const searchTerm = search != null ? String(search).trim() : "";
        const customerNo =
          customer_no != null ? String(customer_no).trim() : "";
        const customerName =
          customer_name != null ? String(customer_name).trim() : "";
        const customerPhone =
          customer_phone != null ? String(customer_phone).trim() : "";
        const requestParams = {
          branch_id: branchId || 1,
          line_id: lineIdsString,
          approval_status: approval_status || "",
          loan_status: loan_status || "",
          page,
          limit,
          ...(registerDay ? { register_day: registerDay } : {}),
          ...(customerNo ? { customer_no: customerNo } : {}),
          ...(customerName ? { customer_name: customerName } : {}),
          ...(customerPhone ? { customer_phone: customerPhone } : {}),
          ...(searchTerm ? { search: searchTerm } : {}),
        };
        console.log(
          "💰 API: getLoanList - GET",
          ENDPOINTS.LOAN.LIST,
          "| params:",
          JSON.stringify(requestParams, null, 2),
        );
        const response = await apiClient.get(ENDPOINTS.LOAN.LIST, {
          params: requestParams,
        });
        const list = response.data?.data ?? response.data;
        // console.log(
        //   "💰 API: getLoanList - Response: data length:",
        //   Array.isArray(list) ? list.length : "N/A",
        //   "| pagination:",
        //   JSON.stringify(response.data?.pagination ?? {}),
        // );
        console.log("💰 API: getLoanList - Response:", JSON.stringify(response.data, null, 2));
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get loan list error:", error);
        throw error;
      }
    },

    getNIPList: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();

        if (!branchId || !lineIdsString) {
          throw new Error(
            "Branch ID or Line ID not found. Please log in again.",
          );
        }
        const {
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
          page = 1,
          limit = 20,
          nip_type,
          register_day = "",
          loantype_id,
        } = params;
        const registerDay =
          register_day != null ? String(register_day).trim() : "";
        const customerNo =
          customer_no != null ? String(customer_no).trim() : "";
        const customerName =
          customer_name != null ? String(customer_name).trim() : "";
        const customerPhone =
          customer_phone != null ? String(customer_phone).trim() : "";
        const searchTerm = search != null ? String(search).trim() : "";
        const requestParams = {
          branch_id: branchId || 1,
          line_id: lineIdsString,
          ...(customerNo ? { customer_no: customerNo } : {}),
          ...(customerName ? { customer_name: customerName } : {}),
          ...(customerPhone ? { customer_phone: customerPhone } : {}),
          ...(searchTerm ? { search: searchTerm } : {}),
          page,
          limit,
          ...(nip_type != null && nip_type !== "" ? { nip_type } : {}),
          ...(loantype_id != null && loantype_id !== "" ? { loantype_id } : {}),
          ...(registerDay ? { register_day: registerDay } : {}),
        };
        console.log(
          "🔗 API: getNIPList - GET",
          ENDPOINTS.LOAN.NIP,
          "| params:",
          JSON.stringify(requestParams, null, 2),
        );
        const response = await apiClient.get(ENDPOINTS.LOAN.NIP, {
          params: requestParams,
          // Home and NIP tab counts request up to 500 rows. The shared client
          // timeout is 10s, which aborts a slow mobile response that Postman still receives.
          timeout: 60000,
        });
        console.log(
          "🔗 API: getNIPList - Response:",
          JSON.stringify(response.data, null, 2),
        );

        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get NIP list error:", error);
        throw error;
      }
    },

    getNIPBalanceSum: async () => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();

        if (!branchId || !lineIdsString) {
          throw new Error(
            "Branch ID or Line ID not found. Please log in again.",
          );
        }

        const params = {
          branch_id: branchId || 1,
          line_id: lineIdsString,
        };
        console.log(
          "💰 API: getNIPBalanceSum - GET",
          ENDPOINTS.LOAN.NIP_BALANCE_SUM,
          "| params:",
          JSON.stringify(params),
        );
        const response = await apiClient.get(ENDPOINTS.LOAN.NIP_BALANCE_SUM, {
          params,
          skipGlobalLoader: true,
        });
        console.log(
          "💰 API: getNIPBalanceSum - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get NIP balance sum error:", error);
        throw error;
      }
    },

    getLoanTypes: async () => {
      try {
        console.log("💰 API: getLoanTypes - GET", ENDPOINTS.LOAN.TYPES);
        const response = await apiClient.get(ENDPOINTS.LOAN.TYPES);
        const data = response.data?.data ?? response.data;
        const list = Array.isArray(data) ? data : [];
        console.log("💰 API: getLoanTypes - Response: count:", list.length);
        return list;
      } catch (error) {
        if (__DEV__) console.warn("Get loan types error:", error);
        throw error;
      }
    },

    getLoanTypesByLine: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        const requestParams = {
          branch_id: params.branch_id ?? branchId ?? "1",
          line_id: params.line_id ?? lineIdsString ?? "1",
        };
        console.log(
          "💰 API: getLoanTypesByLine - GET",
          ENDPOINTS.LOAN.TYPES_BY_LINE,
          "| params:",
          requestParams,
        );
        const response = await apiClient.get(ENDPOINTS.LOAN.TYPES_BY_LINE, {
          params: requestParams,
          skipGlobalLoader: true,
        });
        console.log(
          "💰 API: getLoanTypesByLine - Response JSON:",
          JSON.stringify(response.data, null, 2),
        );
        const data = response.data?.data ?? response.data;
        const list = Array.isArray(data) ? data : [];
        console.log("💰 API: getLoanTypesByLine - Response: count:", list.length);
        return list;
      } catch (error) {
        if (__DEV__) console.warn("Get loan types by line error:", error);
        throw error;
      }
    },

    getLoanDetails: async (loanId, options = {}) => {
      try {
        console.log(
          "💰 API: getLoanDetails - GET",
          ENDPOINTS.LOAN.DETAILS(loanId),
        );
        const response = await apiClient.get(ENDPOINTS.LOAN.DETAILS(loanId), {
          skipGlobalLoader: Boolean(options.skipGlobalLoader),
        });
        console.log(
          "💰 API: getLoanDetails - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get loan details error:", error);
        throw error;
      }
    },

    validateLoan: async ({ type, loan_id, customer_id }) => {
      try {
        const payload = {
          type,
          ...(loan_id != null && loan_id !== "" ? { loan_id: String(loan_id) } : {}),
          ...(customer_id != null && customer_id !== "" ? { customer_id: String(customer_id) } : {}),
        };
        console.log(
          "🪪 API: validateLoan - POST",
          ENDPOINTS.LOAN.VALIDATE,
          "| payload:",
          JSON.stringify(payload, null, 2),
        );
        const response = await apiClient.post(ENDPOINTS.LOAN.VALIDATE, payload, {
          skipGlobalLoader: true,
        });
        console.log(
          "🪪 API: validateLoan - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Validate loan error:", error);
        throw error;
      }
    },

    createNIPCollection: async (payload) => {
      try {
        if (isFormDataPayload(payload)) {
          const data = await sendFormDataRequest(
            "POST",
            ENDPOINTS.LOAN.NIP_COLLECTION,
            payload,
          );
          console.log(
            "🌱 API: createNIPCollection (multipart) - Response:",
            JSON.stringify(data, null, 2),
          );
          return data;
        }

        console.log(
          "🌱 API: createNIPCollection - Payload:",
          JSON.stringify(payload, null, 2),
        );

        const response = await apiClient.post(
          ENDPOINTS.LOAN.NIP_COLLECTION,
          payload,
        );

        console.log(
          "🌱 API: createNIPCollection - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Create NIP collection error:", error);
        throw error;
      }
    },

    renewLoan: async (payload) => {
      try {
        console.log(
          "💰 API: renewLoan - POST",
          ENDPOINTS.LOAN.RENEWAL,
          "| payload:",
          JSON.stringify(payload, null, 2),
        );
        const response = await apiClient.post(ENDPOINTS.LOAN.RENEWAL, payload);
        console.log(
          "💰 API: renewLoan - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Renew loan error:", error);
        throw error;
      }
    },

    createExistingCustomerLoan: async (customerId, formData) => {
      try {
        const path = ENDPOINTS.LOAN.EXISTING_CUSTOMER(customerId);
        console.log(
          "👤 API: createExistingCustomerLoan - POST",
          path,
          "| payload:",
          JSON.stringify(serializeFormDataForLog(formData), null, 2),
        );
        return await sendFormDataRequest("POST", path, formData, 60000);
      } catch (error) {
        if (__DEV__) console.warn("Create existing customer loan error:", error);
        throw error;
      }
    },

    updateLoanGiven: async (loanId, formData) => {
      try {
        const path = ENDPOINTS.LOAN.GIVEN_UPDATE(loanId);
        console.log("💰 API: updateLoanGiven - PUT", path, "| loanId:", loanId);
        const data = await sendFormDataRequest("PUT", path, formData, 30000);
        console.log("💰 API: updateLoanGiven - response data", data);
        return data;
      } catch (error) {
        if (__DEV__) console.warn("Update loan given error:", error);
        throw error;
      }
    },
  },

  // Expense category (active list for expense type selection)
  // expenseCategory: {
  //   getActiveList: async () => {
  //     try {
  //        const userId = await AsyncStorage.getItem('userId');
  //        const params = {};
  //        if (userId && String(userId).trim()) {
  //          params.user_id = String(userId).trim();
  //        }
  //        const response = await apiClient.get(ENDPOINTS.EXPENSE_CATEGORY.ACTIVE_LIST, { params });
  //       const response = await apiClient.get(ENDPOINTS.EXPENSE_CATEGORY.ACTIVE_LIST);
  //       const data = response.data?.data ?? response.data;
  //       const list = Array.isArray(data) ? data : [];
  //       return list;
  //     } catch (error) {
  //       if (__DEV__) console.warn('Get active expense categories error:', error);
  //       throw error;
  //     }
  //   },
  // },

  expenseCategory: {
    getActiveList: async () => {
      try {
        const response = await apiClient.get(
          ENDPOINTS.EXPENSE_CATEGORY.ACTIVE_LIST,
        );
        const data = response.data?.data ?? response.data;
        const list = Array.isArray(data) ? data : [];
        return list;
      } catch (error) {
        if (__DEV__)
          console.warn("Get active expense categories error:", error);
        throw error;
      }
    },
  },

  city: {
    getActiveList: async () => {
      try {
        const { branchId } = await getLineAndBranchIds();
        const params = { branch_id: branchId || 1 };
        console.log(
          "🏙️ API: getActiveCities - GET",
          ENDPOINTS.CITY.ACTIVE_LIST,
          "| params:",
          params,
        );
        const response = await apiClient.get(ENDPOINTS.CITY.ACTIVE_LIST, {
          params,
          skipGlobalLoader: true,
        });
        const raw = response.data?.data ?? response.data;
        const list = Array.isArray(raw) ? raw : [];
        return list.map((item) => ({
          id: item.id,
          city_name: item.city_name,
        }));
      } catch (error) {
        if (__DEV__) console.warn("Get active cities error:", error);
        throw error;
      }
    },
    create: async (cityName) => {
      try {
        const { branchId } = await getLineAndBranchIds();
        const payload = {
          city_name: String(cityName || "").trim(),
          branch_id: Number(branchId) || 1,
          active: 1,
        };
        console.log(
          "🏙️ API: createCity - POST",
          ENDPOINTS.CITY.CREATE,
          "| payload:",
          payload,
        );
        const response = await apiClient.post(ENDPOINTS.CITY.CREATE, payload, {
          skipGlobalLoader: true,
        });
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Create city error:", error);
        throw error;
      }
    },
  },

  // Expense (list with pagination + create)
  expense: {
    getList: async (params = {}) => {
      try {
        const { page = 1, limit = 10 } = params;
        const response = await apiClient.get(ENDPOINTS.EXPENSE.LIST, {
          params: { page, limit },
        });
        const raw = response.data;
        const list = Array.isArray(raw?.data)
          ? raw.data
          : Array.isArray(raw)
            ? raw
            : [];
        const pag = raw?.pagination ?? {};
        return {
          data: list,
          pagination: {
            currentPage: pag.currentPage ?? page,
            hasNextPage: Boolean(pag.hasNextPage),
            totalPages: pag.totalPages ?? 1,
          },
        };
      } catch (error) {
        if (__DEV__) console.warn("Get expense list error:", error);
        throw error;
      }
    },

    create: async (payload) => {
      try {
        const branchId = await AsyncStorage.getItem("branchId");
        const lineId = await AsyncStorage.getItem("lineId");

        const formData = new FormData();
        formData.append("title", String(payload.title ?? ""));
        formData.append("category", String(payload.category ?? ""));
        formData.append("amount", String(payload.amount ?? ""));
        formData.append("date", String(payload.date ?? ""));
        formData.append("description", String(payload.description ?? ""));
        formData.append("branch_id", String(branchId ?? "1"));
        formData.append("line_id", String(lineId ?? "1"));
        if (payload.lineuser != null && payload.lineuser !== "") {
          formData.append("lineuser", String(payload.lineuser));
        }

        const receiptPart = buildImageFilePart(
          payload.receiptImageUri,
          "receipt_image.jpg",
        );
        if (receiptPart) {
          formData.append("receipt_image", receiptPart);
        }

        console.log("💰 API: expense.create - POST", ENDPOINTS.EXPENSE.CREATE);
        const data = await sendFormDataRequest(
          "POST",
          ENDPOINTS.EXPENSE.CREATE,
          formData,
          30000,
        );
        console.log(
          "💰 API: expense.create - response:",
          JSON.stringify(data, null, 2),
        );
        return data;
      } catch (error) {
        if (__DEV__) console.warn("Create expense error:", error);
        if (error.name === "AbortError") {
          if (__DEV__) console.warn("Create expense - request timed out");
        }
        throw error;
      }
    },

    deleteExpense: async (expenseId) => {
      try {
        if (expenseId == null || expenseId === "") {
          throw new Error("Expense ID is required for delete.");
        }
        console.log(
          "🗑️ API: deleteExpense - DELETE",
          ENDPOINTS.EXPENSE.DELETE(expenseId),
        );
        const response = await apiClient.delete(
          ENDPOINTS.EXPENSE.DELETE(expenseId),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Delete expense error:", error);
        throw error;
      }
    },
  },

  /** GET /branch-users?branch_id= — users with lines for expense lineuser picker */
  branchUsers: {
    getList: async (branchId) => {
      try {
        const id = branchId ?? (await AsyncStorage.getItem("branchId"));
        if (!id) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const response = await apiClient.get(ENDPOINTS.BRANCH_USERS.LIST, {
          params: { branch_id: id },
        });
        const body = response.data;
        const data = body?.data ?? body;
        const users = Array.isArray(data?.users) ? data.users : [];
        return users;
      } catch (error) {
        if (__DEV__) console.warn("Get branch users error:", error);
        throw error;
      }
    },
  },

  // Collection Services
  // App Services
  app: {
    getVersion: async (options = {}) => {
      try {
        const clientHeaders = await getClientHeaders();
        console.log(
          "📱 API: getVersion - GET",
          ENDPOINTS.APP.VERSION,
          "| client headers:",
          JSON.stringify(clientHeaders),
        );
        const response = await apiClient.get(ENDPOINTS.APP.VERSION, {
          headers: clientHeaders,
          skipGlobalLoader: Boolean(options.skipGlobalLoader),
        });
        console.log(
          "📱 API: getVersion - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("App version check error:", error);
        throw error;
      }
    },
  },

  // Dashboard Services
  dashboard: {
    getTodayStats: async (options = {}) => {
      try {
        const deviceId = await AsyncStorage.getItem("deviceId");
        const params = deviceId ? { device_id: deviceId } : {};
        const clientHeaders = await getClientHeaders();
        console.log(
          "📊 API: getTodayStats - client headers:",
          JSON.stringify(clientHeaders),
          "| params:",
          JSON.stringify(params),
        );
        const response = await apiClient.get(ENDPOINTS.DASHBOARD.TODAY, {
          params,
          headers: clientHeaders,
          skipGlobalLoader: Boolean(options.skipGlobalLoader),
        });
        console.log('📊 API: getTodayStats - Response:', JSON.stringify(response.data, null, 2));
        return response.data;
      } catch (error) {
        throw error;
      }
    },
  },

  // Collection Services
  collection: {
    getCollectionList: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();

        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const {
          customer_phone = "",
          customer_name = "",
          collection_date = "",
          search = "",
          registered_day = "",
          customer_id = "",
          page,
          limit,
        } = params;
        const searchTrimmed = typeof search === "string" ? search.trim() : "";
        const requestParams = {
          branch_id: branchId,
          line_id: lineIdsString,
          ...(customer_phone && { customer_phone }),
          ...(customer_name && { customer_name }),
          ...(collection_date && { collection_date }),
          ...(searchTrimmed && { search: searchTrimmed }),
          ...(registered_day && { registered_day }),
          ...(customer_id && { customer_id }),
          ...(page != null && { page }),
          ...(limit != null && { limit }),
        };
        console.log(
          "📋 API: getCollectionList - GET",
          ENDPOINTS.COLLECTION.LIST,
          "| params:",
          requestParams,
        );
        const response = await apiClient.get(ENDPOINTS.COLLECTION.LIST, {
          params: requestParams,
        });
        const list =
          response.data?.response ?? response.data?.data ?? response.data;
        console.log(
          "📋 API: getCollectionList - Response: data length:",
          Array.isArray(list) ? list.length : "N/A",
          "| full:",
          response.data,
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get collection list error:", error);
        throw error;
      }
    },

    getRegisteredDayCollections: async (params = {}) => {
      try {
        const {
          registered_day = "",
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
          page,
          limit,
        } = params;
        const searchTrimmed = typeof search === "string" ? search.trim() : "";
        const customerNoTrimmed =
          typeof customer_no === "string" ? customer_no.trim() : "";
        const customerNameTrimmed =
          typeof customer_name === "string" ? customer_name.trim() : "";
        const customerPhoneTrimmed =
          typeof customer_phone === "string" ? customer_phone.trim() : "";
        const requestParams = {
          ...(registered_day && { registered_day }),
          ...(customerNoTrimmed && { customer_no: customerNoTrimmed }),
          ...(customerNameTrimmed && { customer_name: customerNameTrimmed }),
          ...(customerPhoneTrimmed && { customer_phone: customerPhoneTrimmed }),
          ...(searchTrimmed && { search: searchTrimmed }),
          ...(page != null && { page }),
          ...(limit != null && { limit }),
        };
        console.log(
          "📋 API: getRegisteredDayCollections - GET",
          ENDPOINTS.COLLECTION.REGISTERED_DAY,
          "| params:",
          requestParams,
        );
        const response = await apiClient.get(
          ENDPOINTS.COLLECTION.REGISTERED_DAY,
          {
            params: requestParams,
          },
        );
        const list =
          response.data?.response ?? response.data?.data ?? response.data;
        console.log(
          "📋 API: getRegisteredDayCollections - Response: data length:",
          Array.isArray(list) ? list.length : "N/A",
          "| full:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__)
          console.warn("Get registered-day collections error:", error);
        throw error;
      }
    },

    getUnpaidCollections: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const {
          page = 1,
          limit = 10,
          collection_date = "",
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
          customer_id = "",
          loan_type = "",
        } = params;
        const searchTrimmed = typeof search === "string" ? search.trim() : "";
        const customerNoTrimmed =
          typeof customer_no === "string" ? customer_no.trim() : "";
        const customerNameTrimmed =
          typeof customer_name === "string" ? customer_name.trim() : "";
        const customerPhoneTrimmed =
          typeof customer_phone === "string" ? customer_phone.trim() : "";
        const requestParams = {
          page,
          limit,
          branch_id: branchId,
          line_id: lineIdsString,
          ...(collection_date && { collection_date }),
          ...(customerNoTrimmed && { customer_no: customerNoTrimmed }),
          ...(customerNameTrimmed && { customer_name: customerNameTrimmed }),
          ...(customerPhoneTrimmed && { customer_phone: customerPhoneTrimmed }),
          ...(searchTrimmed && { search: searchTrimmed }),
          ...(customer_id && { customer_id }),
          ...(loan_type && { loan_type }),
        };
        const inflightKey = JSON.stringify(requestParams);
        const existingRequest = unpaidCollectionsInflight.get(inflightKey);
        if (existingRequest) return existingRequest;

        console.log(
          "📋 API: getUnpaidCollections - GET",
          ENDPOINTS.COLLECTION.UNPAID_LIST,
          "| params:",
          requestParams,
        );
        const request = apiClient.get(ENDPOINTS.COLLECTION.UNPAID_LIST, {
          params: requestParams,
          timeout: 30000,
        }).finally(() => {
          unpaidCollectionsInflight.delete(inflightKey);
        });
        const shared = request.then((response) => response.data);
        shared.catch(() => { });
        unpaidCollectionsInflight.set(inflightKey, shared);
        const response = await request;

        console.log('📋 API: getUnpaidCollections - response:', response.data);
        const collections = response.data?.data?.collections ?? [];
        const list = Array.isArray(collections) ? collections : [];
        console.log(
          "📋 API: getUnpaidCollections - count:",
          list.length,
          "| pagination:",
          JSON.stringify(response.data?.pagination ?? {}),
        );
        return response.data;
      } catch (error) {
        const apiResponse =
          error?.response?.data ??
          error?.details?.response?.data ??
          error?.details?.request?._response ??
          error?.request?._response ??
          null;
        //console.log("📋 API: getUnpaidCollections - response:", apiResponse);
        if (__DEV__) console.warn("Get unpaid collections error:", error);
        throw error;
      }
    },

    getPaidCollections: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const {
          page = 1,
          limit = 20,
          collection_date = "",
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
          customer_id = "",
          loan_type = "",
        } = params;
        const searchTrimmed = typeof search === "string" ? search.trim() : "";
        const customerNoTrimmed =
          typeof customer_no === "string" ? customer_no.trim() : "";
        const customerNameTrimmed =
          typeof customer_name === "string" ? customer_name.trim() : "";
        const customerPhoneTrimmed =
          typeof customer_phone === "string" ? customer_phone.trim() : "";
        const requestParams = {
          page,
          limit,
          branch_id: branchId,
          line_id: lineIdsString,
          ...(collection_date && { collection_date }),
          ...(customerNoTrimmed && { customer_no: customerNoTrimmed }),
          ...(customerNameTrimmed && { customer_name: customerNameTrimmed }),
          ...(customerPhoneTrimmed && { customer_phone: customerPhoneTrimmed }),
          ...(searchTrimmed && { search: searchTrimmed }),
          ...(customer_id && { customer_id }),
          ...(loan_type && { loan_type }),
        };
        console.log(
          "📋 API: getPaidCollections - GET",
          ENDPOINTS.COLLECTION.PAID_LIST,
          "| params:",
          requestParams,
        );
        const response = await apiClient.get(ENDPOINTS.COLLECTION.PAID_LIST, {
          params: requestParams,
        });
        console.log(
          "📋 API: getPaidCollections - response:",
          JSON.stringify(response.data, null, 2),
        );
        const collections = response.data?.data?.collections ?? [];
        const list = Array.isArray(collections) ? collections : [];
        console.log(
          "📋 API: getPaidCollections - count:",
          list.length,
          "| pagination:",
          JSON.stringify(response.data?.pagination ?? {}),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get paid collections error:", error);
        throw error;
      }
    },

    getDelayedCollections: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const {
          page = 1,
          limit = 20,
          delay_unit = "weeks",
          customer_no = "",
          customer_name = "",
          customer_phone = "",
          search = "",
        } = params;
        const searchTrimmed = typeof search === "string" ? search.trim() : "";
        const customerNoTrimmed =
          typeof customer_no === "string" ? customer_no.trim() : "";
        const customerNameTrimmed =
          typeof customer_name === "string" ? customer_name.trim() : "";
        const customerPhoneTrimmed =
          typeof customer_phone === "string" ? customer_phone.trim() : "";
        const requestParams = {
          branch_id: branchId,
          line_id: lineIdsString,
          delay_unit,
          page,
          limit,
          ...(customerNoTrimmed && { customer_no: customerNoTrimmed }),
          ...(customerNameTrimmed && { customer_name: customerNameTrimmed }),
          ...(customerPhoneTrimmed && { customer_phone: customerPhoneTrimmed }),
          ...(searchTrimmed && { search: searchTrimmed }),
        };
        // console.log(
        //   "📋 API: getDelayedCollections - GET",
        //   ENDPOINTS.COLLECTION.DELAY_LIST,
        //   "| params:",
        //   requestParams,
        // );
        const response = await apiClient.get(ENDPOINTS.COLLECTION.DELAY_LIST, {
          params: requestParams,
        });
        const collections =
          response.data?.data?.collections ?? response.data?.data ?? [];
        const list = Array.isArray(collections) ? collections : [];
        // console.log(
        //   "📋 API: getDelayedCollections - count:",
        //   list.length,
        //   "| pagination:",
        //   JSON.stringify(response.data?.pagination ?? {}),
        // );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get delayed collections error:", error);
        throw error;
      }
    },

    // updateAmount: async (collectionId, payload) => {
    //   try {
    //     const url = ENDPOINTS.COLLECTION.UPDATE_AMOUNT(collectionId);
    //     console.log('📋 API: updateCollectionAmount - PATCH', url, '| payload:', JSON.stringify(payload, null, 2));
    //     const response = await apiClient.patch(url, payload);
    //     return response.data;
    //   } catch (error) {
    //     if (__DEV__) console.warn('Update collection amount error:', error);
    //     throw error;
    //   }
    // },

    updateAmount: async (collectionId, payload) => {
      try {
        const path = ENDPOINTS.COLLECTION.UPDATE_AMOUNT(collectionId);
        if (isFormDataPayload(payload)) {
          const data = await sendFormDataRequest("PUT", path, payload, 30000);
          console.log(
            "📋 API: updateCollectionAmount (multipart) - Response:",
            JSON.stringify(data, null, 2),
          );
          return data;
        }

        console.log(
          "📋 API: updateCollectionAmount - PUT",
          path,
          "| payload:",
          JSON.stringify(payload, null, 2),
        );
        const response = await apiClient.put(path, payload, {
          skipGlobalLoader: true,
          timeout: 30000,
        });
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Update collection amount error:", error);
        throw error;
      }
    },

    getCollectionHistory: async (params = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const { from_date = "", to_date = "", page = 1, limit = 10 } = params;
        const requestParams = {
          branch_id: branchId,
          line_id: lineIdsString,
          ...(from_date && { from_date }),
          ...(to_date && { to_date }),
          page,
          limit,
        };
        console.log(
          "📋 API: getCollectionHistory - GET",
          ENDPOINTS.COLLECTION.HISTORY,
          "| params:",
          JSON.stringify(requestParams, null, 2),
        );
        const response = await apiClient.get(ENDPOINTS.COLLECTION.HISTORY, {
          params: requestParams,
        });
        const data = response.data?.data || {};
        console.log(
          "📋 API: getCollectionHistory - Response: collections length:",
          Array.isArray(data?.collections) ? data.collections.length : "N/A",
          "| stats:",
          JSON.stringify(data?.stats ?? {}),
          "| pagination:",
          JSON.stringify(response.data?.pagination ?? {}),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get collection history error:", error);
        throw error;
      }
    },

    submitClosingAccount: async (payload = {}) => {
      try {
        const { branchId, lineIdsString } = await getLineAndBranchIds();
        if (!branchId) {
          throw new Error("Branch ID not found. Please log in again.");
        }
        const body = {
          branch_id: branchId,
          line_id: lineIdsString,
          ...payload,
        };
        console.log(
          "📋 API: submitClosingAccount - POST",
          ENDPOINTS.COLLECTION.CLOSING_ACCOUNT,
          "| body:",
          JSON.stringify(body, null, 2),
        );
        const response = await apiClient.post(
          ENDPOINTS.COLLECTION.CLOSING_ACCOUNT,
          body,
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Submit closing account error:", error);
        throw error;
      }
    },
  },

  upfrontCash: {
    getOpeningBalance: async (params = {}) => {
      try {
        const {
          from_date = "",
          to_date = "",
          agent_id = "4",
          page = 1,
          limit = 20,
        } = params;

        const requestParams = {
          agent_id,
          ...(from_date && { from_date }),
          ...(to_date && { to_date }),
          page,
          limit,
        };

        console.log("💰 API: getOpeningBalance - Starting request");
        console.log(
          "💰 API: Endpoint:",
          ENDPOINTS.UPFRONT_CASH.OPENING_BALANCE,
        );
        console.log(
          "💰 API: Full URL:",
          apiClient.defaults?.baseURL + ENDPOINTS.UPFRONT_CASH.OPENING_BALANCE,
        );
        console.log(
          "💰 API: Request Params:",
          JSON.stringify(requestParams, null, 2),
        );
        console.log(
          "💰 API: Query String:",
          new URLSearchParams(requestParams).toString(),
        );

        // Validate no undefined/null params
        Object.keys(requestParams).forEach((key) => {
          if (requestParams[key] === undefined || requestParams[key] === null) {
            console.warn(
              "⚠️ API Warning: Param",
              key,
              "is",
              requestParams[key],
            );
          }
        });

        const response = await apiClient.get(
          ENDPOINTS.UPFRONT_CASH.OPENING_BALANCE,
          { params: requestParams },
        );

        console.log("💰 API: Response Status:", response.status);
        console.log("💰 API: Response Headers:", response.headers);
        console.log(
          "💰 API: Response Data:",
          JSON.stringify(response.data, null, 2),
        );
        console.log(
          "💰 API: Records Count:",
          response.data?.data?.length ?? response.data?.length ?? "N/A",
        );

        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("❌ API: getOpeningBalance - Error Details:");
        if (__DEV__) console.warn("❌ Error Message:", error.message);
        if (__DEV__) console.warn("❌ Error Status:", error.response?.status);
        if (__DEV__) console.warn("❌ Error Data:", error.response?.data);
        if (__DEV__) console.warn("❌ Error Config:", error.config);
        throw error;
      }
    },

    createFrontCash: async (payload) => {
      try {
        console.log(
          "💰 API: createFrontCash - POST",
          ENDPOINTS.UPFRONT_CASH.CREATE,
          "| body:",
          JSON.stringify(payload, null, 2),
        );
        const response = await apiClient.post(
          ENDPOINTS.UPFRONT_CASH.CREATE,
          payload,
        );
        console.log(
          "💰 API: createFrontCash - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Create front cash error:", error);
        throw error;
      }
    },

    closeOpeningAccount: async (payload = {}) => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== "granted") {
          throw new Error("Location permission is required to close the account.");
        }
        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        const latitude = position?.coords?.latitude;
        const longitude = position?.coords?.longitude;
        let address = "";
        try {
          const places = await Location.reverseGeocodeAsync({
            latitude,
            longitude,
          });
          const place = places?.[0];
          if (place) {
            address = [
              place.name,
              place.street,
              place.district,
              place.city,
              place.region,
              place.postalCode,
              place.country,
            ]
              .filter(Boolean)
              .join(", ");
          }
        } catch (geoError) {
          if (__DEV__) console.warn("Close account reverse geocode:", geoError);
        }

        const body = {
          ...payload,
          latitude,
          longitude,
          address,
        };
        console.log(
          "💰 API: closeOpeningAccount - POST",
          ENDPOINTS.UPFRONT_CASH.CLOSE_ACCOUNT,
          "| body:",
          JSON.stringify(body, null, 2),
        );
        const response = await apiClient.post(
          ENDPOINTS.UPFRONT_CASH.CLOSE_ACCOUNT,
          body,
        );
        console.log(
          "💰 API: closeOpeningAccount - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Close opening account error:", error);
        throw error;
      }
    },

    /**
     * GET /close-account-view — weekly plan + expenses for Cash Account screen.
     * line_id / branch_id default from AsyncStorage when omitted.
     */
    getCloseAccountView: async (params = {}) => {
      try {
        const { branchId, lineIds } = await getLineAndBranchIds();
        const {
          from_date = "",
          to_date = "",
          line_id = lineIds?.[0] ?? "1",
          branch_id = branchId || "1",
        } = params;

        const requestParams = {
          ...(from_date && { from_date }),
          ...(to_date && { to_date }),
          line_id,
          branch_id,
        };

        console.log(
          "💰 API: getCloseAccountView - GET",
          ENDPOINTS.CLOSE_ACCOUNT_VIEW,
          "| params:",
          JSON.stringify(requestParams, null, 2),
        );
        const response = await apiClient.get(ENDPOINTS.CLOSE_ACCOUNT_VIEW, {
          params: requestParams,
        });
        console.log(
          "💰 API: getCloseAccountView - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Get close account view error:", error);
        throw error;
      }
    },
  },

  companyVaravu: {
    create: async (payload) => {
      try {
        console.log(
          "🏢 API: companyVaravu.create - POST",
          ENDPOINTS.COMPANY_VARAVU.CREATE,
          "| body:",
          JSON.stringify(payload, null, 2),
        );
        const response = await apiClient.post(
          ENDPOINTS.COMPANY_VARAVU.CREATE,
          payload,
        );
        console.log(
          "🏢 API: companyVaravu.create - Response:",
          JSON.stringify(response.data, null, 2),
        );
        return response.data;
      } catch (error) {
        if (__DEV__) console.warn("Create company varavu error:", error);
        throw error;
      }
    },
  },

  attendance: {
    /** Mark attendance. multipart FormData: user_id, status, time, latitude, longitude, address, image */
    markPresent: async (formData) => {
      try {
        const path = ENDPOINTS.ATTENDANCE.MARK;
        return await sendFormDataRequest("POST", path, formData, 30000);
      } catch (error) {
        if (__DEV__) console.warn("Mark attendance error:", error);
        throw error;
      }
    },
  },

  /** POST /attendance/location-tracking — only while checked in; no global loader */
  location: {
    send: async ({ user_id, latitude, longitude, location, time } = {}) => {
      try {
        const authToken = await AsyncStorage.getItem("authToken");
        if (!authToken) {
          return { success: false, skipped: true, reason: "no_session" };
        }
        console.log("user_id_authToken", authToken);
        // Headless / closed app: restore check-in flags from storage before gate.
        try {
          const pairs = await AsyncStorage.multiGet([
            "attendance_allow_location",
            "attendance_capture_time",
            "attendance_status",
          ]);
          const allow = pairs?.[0]?.[1];
          const capture = pairs?.[1]?.[1];
          const status = pairs?.[2]?.[1];
          if (allow === "0" || allow === "1") {
            ATTENDANCE.allow_location = Number(allow);
          }
          if (capture != null && Number.isFinite(Number(capture))) {
            ATTENDANCE.capture_time = Number(capture);
          }
          if (status != null && Number.isFinite(Number(status))) {
            ATTENDANCE.attendance_status = Number(status);
          }
        } catch (e) {
          // ignore — use in-memory ATTENDANCE
        }

        if (
          ATTENDANCE.allow_location !== 1 ||
          !isAttendanceCheckedIn() ||
          Number(ATTENDANCE.capture_time) <= 0
        ) {
          return { success: false, skipped: true };
        }

        const storedUserId = await AsyncStorage.getItem("userId");
        const finalUserId =
          user_id ?? (storedUserId != null ? Number(storedUserId) : null);
        const payload = {
          user_id: finalUserId,
          latitude,
          longitude,
          location: location || "",
          time: time || getServerDateTimeISO(),
        };
        if (__DEV__) {
          console.log(
            `[location.track] POST /location-tracking @ ${JSON.stringify(payload)} (capture_time=${ATTENDANCE.capture_time}m)`,
          );
        }
        const response = await apiClient.post(
          ENDPOINTS.LOCATION.TRACK,
          payload,
          {
            skipGlobalLoader: true,
            skipApiLog: true,
          },
        );
        const data = response.data;
        if (__DEV__) {
          console.log(
            "[location.track] response:",
            JSON.stringify(data, null, 2),
          );
        }
        applyAttendanceFromResponse(data);
        const successMessage =
          data?.message ||
          (data?.success === false
            ? "Location update rejected by server."
            : "Location update posted.");
        await notifyLocationSendResult({
          success: data?.success !== false,
          message: successMessage,
        });

        try {
          await handleDelayProximityFromLocationResponse(data, {
            latitude: payload.latitude,
            longitude: payload.longitude,
          });
        } catch (overlayErr) {
          if (__DEV__) {
            console.warn(
              "[location.track] delay proximity overlay:",
              overlayErr?.message || overlayErr,
            );
          }
        }

        const {
          syncLocationTracking,
          persistLocationTrackingFlags,
        } = require("../../utils/locationTracker");
        await persistLocationTrackingFlags();
        if (ATTENDANCE.allow_location !== 1 || !isAttendanceCheckedIn()) {
          await syncLocationTracking();
        }
        return data;
      } catch (error) {
        applyAttendanceFromResponse(error?.response?.data);
        const msg = error?.response?.data?.message;
        const companyOff =
          error?.response?.data?.allow_location === 0 ||
          error?.response?.data?.attendance?.allow_location === 0;
        const notCheckedIn =
          msg ===
          "Location tracking allowed only after check-in and before checkout" ||
          error?.response?.data?.user_allow_location === 0 ||
          error?.response?.data?.attendance?.user_allow_location === 0;

        if (companyOff) {
          ATTENDANCE.allow_location = 0;
          try {
            const {
              persistLocationTrackingFlags,
              syncLocationTracking,
            } = require("../../utils/locationTracker");
            persistLocationTrackingFlags();
            syncLocationTracking();
          } catch (e) {
            // ignore
          }
        } else if (notCheckedIn) {
          ATTENDANCE.user_allow_location = 0;
          try {
            const {
              persistLocationTrackingFlags,
              syncLocationTracking,
            } = require("../../utils/locationTracker");
            persistLocationTrackingFlags();
            syncLocationTracking();
          } catch (e) {
            // ignore
          }
        }
        if (__DEV__) {
          console.warn("[location.track] error:", error?.message || error);
          if (error?.response?.data) {
            console.warn(
              "[location.track] error response:",
              JSON.stringify(error.response.data, null, 2),
            );
          }
        }
        await notifyLocationSendResult({
          success: false,
          message: msg || error?.message || "Location update failed.",
        });
        return { success: false, dummy: true };
      }
    },
  },
};

// Export individual services for backward compatibility
export const authService = apiServices.auth;
export const customerService = apiServices.customer;
export const collectionService = apiServices.collection;
export const loanService = apiServices.loan;
export const upfrontCashService = apiServices.upfrontCash;

export default apiServices;
