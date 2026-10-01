// Both Close and Later dismiss only this browser session, without changing notification consent.
export function dismissOnboarding(setVisible) {
  try { sessionStorage.setItem('leobms.onboardSnoozed', '1'); } catch { /* storage may be blocked */ }
  setVisible(false);
}
