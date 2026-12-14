import { readonly, ref } from 'vue';

const STORAGE_KEY = 'prepbench.cloud_demo_banner_dismissed';

function readDismissed(): boolean {
	if (typeof window === 'undefined') {
		return false;
	}
	try {
		return window.localStorage.getItem(STORAGE_KEY) === '1';
	} catch {
		return false;
	}
}

const dismissed = ref<boolean>(readDismissed());

export function dismissCloudDemoBanner(): void {
	dismissed.value = true;
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.setItem(STORAGE_KEY, '1');
		} catch {
			// Ignore storage quota / privacy mode errors
		}
	}
}

export function resetCloudDemoBanner(): void {
	dismissed.value = false;
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.removeItem(STORAGE_KEY);
		} catch {
			// Ignore storage errors
		}
	}
}

/** Exposes persisted dismissal state for the Cloud Demo AI chat notice banner. */
export function useCloudDemoBannerState() {
	return {
		dismissed: readonly(dismissed),
		dismiss: dismissCloudDemoBanner,
		reset: resetCloudDemoBanner,
	};
}
