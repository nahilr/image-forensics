export function cloneSettings(values = {}) {
  const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) && value !== '' && value != null
    ? Math.max(min, Math.min(max, Number(value))) : fallback;
  return {
    blockExponent: Math.round(bounded(values.blockExponent, 4, 1, 5)),
    maxImageSize: Math.round(bounded(values.maxImageSize, 1024, 128, 2048)),
    ...(values.minContrast != null && values.minContrast !== '' ? { minContrast: Math.round(bounded(values.minContrast, 0, 0, 100)) } : {}),
    ...(values.minSeparation != null && values.minSeparation !== '' ? { minSeparation: Math.round(bounded(values.minSeparation, 0, 0, 250)) } : {}),
    ...(values.minPairs != null && values.minPairs !== '' ? { minPairs: Math.round(bounded(values.minPairs, 1, 1, 50)) } : {}),
  };
}
