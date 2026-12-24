import { useCallback, useRef, useState } from 'react';
import { apiServices } from '../api/services/apiServices';
import { getApiErrorMessage } from './alertService';
import { buildImageFilePart } from './formDataHelper';

/**
 * Parses `is_aathar` (`0`/`1` or false/true) strictly into a boolean.
 * (Replaced by `POST /loan/validate` -> `get_aadhar`; kept commented for reference.)
 *
 * @param {*} value
 * @returns {boolean}
 */
// function parseIsAatharFlag(value) {
//   if (typeof value === 'boolean') return value;
//   if (value === 1 || value === '1') return true;
//   if (value === 0 || value === '0') return false;
//   if (typeof value === 'string') {
//     const normalized = value.trim().toLowerCase();
//     if (normalized === 'true') return true;
//     if (normalized === 'false') return false;
//   }
//   throw new Error('Invalid is_aathar value returned from server.');
// }

/**
 * Calls `GET /loan/details/{id}` and reads `data.loan.is_aathar` (`0`/`1` or boolean).
 * (Replaced by `POST /loan/validate` -> `get_aadhar`; kept commented for reference.)
 *
 * @param {string|number} loanId
 * @returns {Promise<boolean>}
 */
// export async function fetchAadharImagePresence(loanId) {
//   if (loanId == null || loanId === '') {
//     throw new Error('Loan ID is required to check Aadhar status.');
//   }
//
//   const response = await apiServices.loan.getLoanDetails(loanId, {
//     skipGlobalLoader: true,
//   });
//
//   const raw =
//     response?.data?.loan?.is_aathar ??
//     response?.data?.is_aathar ??
//     response?.is_aathar;
//
//   const parsed = parseIsAatharFlag(raw);
//   console.log("🪪 Aadhar check:", { loanId, is_aathar: raw, aadharPresent: parsed });
//   return parsed;
// }

/**
 * Parses `get_aadhar` (`0`/`1` or false/true) from `POST /loan/validate`.
 * `0` => Aadhar photo IS required (`aadharPresent = false`).
 * `1` => Aadhar photo is NOT required (`aadharPresent = true`).
 *
 * @param {*} value
 * @returns {boolean} true when Aadhar copy does NOT need to be collected (`get_aadhar === 1`)
 */
function parseGetAadharFlag(value) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error('Invalid get_aadhar value returned from server.');
}

/**
 * Calls `POST /loan/validate` and reads `data.get_aadhar` (`0` = collect Aadhar, `1` = skip).
 * Returns `aadharPresent`: `false` when upload is required (`get_aadhar === 0`),
 * `true` when no photo is required (`get_aadhar === 1`).
 *
 * @param {{ type?: string, loanId?: string|number, customerId?: string|number }} params
 * @returns {Promise<boolean>}
 */
export async function fetchAadharImagePresence({ type = 'collection', loanId, customerId } = {}) {
  const hasLoanId = loanId != null && loanId !== '39613987275';
  const hasCustomerId = customerId != null && customerId !== '';
  if (!hasLoanId && !hasCustomerId) {
    throw new Error('Loan ID or Customer ID is required to validate Aadhar status.');
  }

  const response = await apiServices.loan.validateLoan({
    type,
    loan_id: hasLoanId ? loanId : undefined,
    customer_id: hasCustomerId ? customerId : undefined,
  });

  const raw =
    response?.data?.get_aadhar ??
    response?.get_aadhar;

  const skipUpload = parseGetAadharFlag(raw);
  console.log('🪪 Aadhar validate check:', {
    type,
    loanId,
    customerId,
    get_aadhar: raw,
    aadharPresent: skipUpload,
    requiresUpload: !skipUpload,
  });
  return skipUpload;
}

/**
 * Shared state and POST `/loan/validate` controller for conditional `aadhar_image` capture
 * across collection, intermediate income/renewal, NIP collection, and existing customer loan forms.
 */
export function useAadharCheck() {
  const [aadharPresent, setAadharPresent] = useState(null);
  const [aadharCheckLoading, setAadharCheckLoading] = useState(false);
  const [aadharCheckError, setAadharCheckError] = useState('');
  const [aadharImage, setAadharImage] = useState(null);
  const requestIdRef = useRef(0);

  const resetAadharState = useCallback(() => {
    requestIdRef.current += 1;
    setAadharPresent(null);
    setAadharCheckLoading(false);
    setAadharCheckError('');
    setAadharImage(null);
  }, []);

  const checkAadharStatus = useCallback(async (loanId, options = {}) => {
    const { type = 'collection', customerId } = options;
    const requestId = ++requestIdRef.current;
    setAadharPresent(null);
    setAadharCheckError('');
    setAadharImage(null);
    setAadharCheckLoading(true);
    try {
      // const present = await fetchAadharImagePresence(loanId);
      const present = await fetchAadharImagePresence({ type, loanId, customerId });
      if (requestId !== requestIdRef.current) return null;
      setAadharPresent(present);
      return present;
    } catch (err) {
      if (requestId !== requestIdRef.current) return null;
      setAadharCheckError(getApiErrorMessage(err, 'Failed to check Aadhar status.'));
      return null;
    } finally {
      if (requestId === requestIdRef.current) {
        setAadharCheckLoading(false);
      }
    }
  }, []);

  return {
    aadharPresent,
    aadharCheckLoading,
    aadharCheckError,
    aadharImage,
    setAadharImage,
    checkAadharStatus,
    resetAadharState,
  };
}

/**
 * Builds a multipart FormData payload containing payment fields and `aadhar_image`.
 *
 * @param {Record<string, unknown>} fields
 * @param {{ uri: string }} aadharImage
 * @returns {FormData}
 */
export function buildPaymentFormDataWithAadhar(fields, aadharImage) {
  const formData = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      formData.append(key, String(value));
    }
  });

  const filePart = buildImageFilePart(aadharImage, 'aadhar_image.jpg');
  if (filePart) {
    formData.append('aadhar_image', filePart);
  }

  return formData;
}
