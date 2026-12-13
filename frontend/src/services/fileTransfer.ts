/**
 * Triggers a browser file download for a JSON string.
 */
export function downloadJsonFile(filename: string, jsonText: string): void {
	const blob = new Blob([jsonText], { type: 'application/json' });
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);
}

/**
 * Opens a native file picker for a `.json` file and returns its text content, or `null` if cancelled.
 */
export function pickJsonFile(): Promise<string | null> {
	return new Promise((resolve, reject) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.json,application/json';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) {
				resolve(null);
				return;
			}
			try {
				resolve(await file.text());
			} catch (err) {
				reject(err);
			}
		};
		input.oncancel = () => resolve(null);
		input.click();
	});
}
