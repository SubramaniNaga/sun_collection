import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Extract loan period string from a `/loan-type/active/list` item.
 * Supports both `loan_period` and `loan_days` keys returned by the API.
 */
export const getLoanTypeItemPeriod = (item) => {
  const raw = item?.loan_period ?? item?.loan_days;
  if (raw == null || String(raw).trim() === '') return '';
  return String(raw).trim();
};

/**
 * Map `/loan-type/active/list` response items into picker option objects.
 */
export const mapLoanTypesToOptions = (list = []) =>
  (Array.isArray(list) ? list : []).map((item) => ({
    label: item?.loan_type ?? String(item?.id ?? ''),
    value: String(item?.id ?? ''),
    loanPeriod: getLoanTypeItemPeriod(item),
  }));

/**
 * Find a loan type option by either its string ID (`value`) or label (case-insensitive).
 */
export const findLoanTypeOption = (options = [], identifier) => {
  if (identifier == null || String(identifier).trim() === '') return null;
  const target = String(identifier).trim();
  const lower = target.toLowerCase();
  return (
    options.find((opt) => String(opt.value) === target) ||
    options.find((opt) => String(opt.label).trim().toLowerCase() === lower) ||
    null
  );
};

/**
 * Resolve agent's default loanTypeId and loanPeriod from `/loan-type/active/list` options
 * using AsyncStorage `loanType` or `loginResponse` `data.loan_type`.
 */
export const resolveAgentLoanDefaults = async (options = []) => {
  const empty = {
    loanTypeId: '',
    loanPeriod: '',
    disableType: false,
    disablePeriod: false,
  };
  if (!Array.isArray(options) || options.length === 0) return empty;

  try {
    const storedLoanType = await AsyncStorage.getItem('loanType');
    let matched = findLoanTypeOption(options, storedLoanType);

    if (!matched) {
      const loginResponse = await AsyncStorage.getItem('loginResponse');
      if (loginResponse) {
        const loginData = JSON.parse(loginResponse);
        matched = findLoanTypeOption(options, loginData?.data?.loan_type);
      }
    }

    if (!matched) return empty;

    if (storedLoanType !== matched.value) {
      await AsyncStorage.setItem('loanType', matched.value);
    }

    return {
      loanTypeId: matched.value,
      loanPeriod: matched.loanPeriod || '',
      disableType: true,
      disablePeriod: Boolean(matched.loanPeriod),
    };
  } catch {
    return empty;
  }
};
