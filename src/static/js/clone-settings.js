export function cloneSettings(values = {}) {
  const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) && value !== '' && value != null
    ? Math.max(min, Math.min(max, Number(value))) : fallback;
  return {
    detail: bounded(values.detail, 20, 0, 200),
    difference: bounded(values.difference, 7, 0, 30),
    blockExponent: Math.round(bounded(values.blockExponent, 4, 1, 5)),
    maxImageSize: Math.round(bounded(values.maxImageSize, 1024, 128, 2048)),
    cluster: Math.round(bounded(values.cluster, 8, 1, 100)),
  };
}
