import { useCallback, useRef, useState } from 'react';
import { apiServices } from '../api/services/apiServices';
import { getApiErrorMessage } from './alertService';

/**
 * Parses `is_aathar` (`0`/`1` or `false`/`true`) strictly into a boolean.
 *
 * @param {*} value
 * @returns {boolean}
 */
function parseIsAatharFlag(value) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error('Invalid is_aathar value returned from server.');
}

/**
 * Calls `GET /loan/details/{id}` and reads `data.loan.is_aathar` (`0`/`1` or boolean).
 *
 * @param {string|number} loanId
 * @returns {Promise<boolean>}
 */
export async function fetchAadharImagePresence(loanId) {
  if (loanId == null || loanId === '') {
    throw new Error('Loan ID is required to check Aadhar status.');
  }

  const response = await apiServices.loan.getLoanDetails(loanId, {
    skipGlobalLoader: true,
  });

  const raw =
    response?.data?.loan?.is_aathar ??
    response?.data?.is_aathar ??
    response?.is_aathar;

  const parsed = parseIsAatharFlag(raw);
  console.log("🪪 Aadhar check:", { loanId, is_aathar: raw, aadharPresent: parsed });
  return parsed;
}

/**
 * Shared state and GET-check controller for conditional `aadhar_image` capture
 * across collection payment forms.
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

  const checkAadharStatus = useCallback(async (loanId) => {
    const requestId = ++requestIdRef.current;
    setAadharPresent(null);
    setAadharCheckError('');
    setAadharImage(null);
    setAadharCheckLoading(true);
    try {
      const present = await fetchAadharImagePresence(loanId);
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

  if (aadharImage?.uri) {
    const uri = aadharImage.uri;
    const rawName = uri.split('/').pop()?.split('?')[0];
    const name = rawName && rawName.length > 0 ? rawName : 'aadhar_image.png';
    const type = uri.toLowerCase().includes('.png') ? 'image/png' : 'image/jpeg';
    formData.append('aadhar_image', { uri, name, type });
  }

  return formData;
}
