// run-cart bounds the native process and escalates to SIGKILL after its grace
// period. Give it time to report the actual failure before killing the driver.
export function captureTimeout(host, fallback, env=process.env) {
  if (host !== 'native' || !env.CW_RUN_TIMEOUT_MS) return fallback;
  const limit=Number(env.CW_RUN_TIMEOUT_MS), grace=Number(env.CW_RUN_KILL_GRACE_MS || 5000);
  if (!Number.isSafeInteger(limit) || limit<=0 || !Number.isSafeInteger(grace) || grace<0) return fallback;
  return Math.max(fallback,limit+grace+10000);
}
