const STORAGE_KEY = "t3code:snap-shot-setup-resume:v1";
let startupChecked = false;

function readSnapShotSetupResume(): { wasEnabled: boolean } | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === "enabled" || value === "disabled") return { wasEnabled: value === "enabled" };
  } catch {}
  return null;
}

export function clearSnapShotSetupResume(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

// Check once per startup so opening System Settings cannot redirect later navigation.
export function shouldResumeSnapShotSetupOnStartup(): boolean {
  if (startupChecked) return false;
  startupChecked = true;
  return readSnapShotSetupResume() !== null;
}
