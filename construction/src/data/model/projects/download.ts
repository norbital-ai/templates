/** Sanitizes a project or document title for use as a download filename prefix. */
export const safeFilename = (raw: string, fallback = 'export'): string =>
	raw.replace(/[^a-zA-Z0-9_-]+/g, '_') || fallback;
