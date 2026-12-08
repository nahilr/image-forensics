export function cloneSettings(values = {}) {
  const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) && value !== '' && value != null
    ? Math.max(min, Math.min(max, Number(value))) : fallback;
  return {
    detail: bounded(values.detail, 45, 0, 200),
    difference: bounded(values.difference, 7, 0, 30),
    cluster: Math.round(bounded(values.cluster, 16, 4, 100)),
  };
}
