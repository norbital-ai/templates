import { Effect, Result, Schema } from 'effect';

/**
 * Kiosk settings & persistent URL station configuration.
 *
 * URL query parameters (`?entity=<id>&voice=1&manual=1`) are the primary source of truth so a
 * bookmarked tablet, Home Screen PWA, or MDM kiosk URL stays permanently pinned to one entity.
 * Local storage mirrors device defaults when a parameter is omitted from the URL.
 */
const STORAGE_KEY = 'norbital.kiosk.settings';

const KioskSettings = Schema.Struct({
	voiceEnabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
	manualEnabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
	entityId: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))
});
export type KioskSettings = Schema.Schema.Type<typeof KioskSettings>;

const KIOSK_SETTINGS_DEFAULTS: KioskSettings = {
	voiceEnabled: true,
	manualEnabled: true,
	entityId: null
};

const storage = (): Storage | null =>
	Result.getOrElse(
		Result.try(() => globalThis.localStorage ?? null),
		() => null
	);

export const readKioskSettings = (): KioskSettings => {
	const raw = Result.getOrElse(
		Result.try(() => storage()?.getItem(STORAGE_KEY) ?? null),
		() => null
	);
	if (raw === null) return KIOSK_SETTINGS_DEFAULTS;
	return Result.getOrElse(
		Schema.decodeUnknownResult(Schema.fromJsonString(KioskSettings))(raw),
		() => KIOSK_SETTINGS_DEFAULTS
	);
};

export const writeKioskSettings = (patch: Partial<KioskSettings>): KioskSettings => {
	const next: KioskSettings = { ...readKioskSettings(), ...patch };
	return Result.getOrElse(
		Result.try(() => {
			storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
			return next;
		}),
		() => next
	);
};

export type KioskUrlParams = Readonly<{
	entityId: string | null;
	voiceEnabled: boolean | null;
	manualEnabled: boolean | null;
}>;

const parseBoolParam = (value: string | null): boolean | null => {
	if (value === null) return null;
	const norm = value.trim().toLowerCase();
	if (norm === '1' || norm === 'true' || norm === 'on') return true;
	if (norm === '0' || norm === 'false' || norm === 'off') return false;
	return null;
};

/** Read station parameters from a URL query string (`?entity=<id>&voice=1&manual=1`). */
export const parseKioskUrlParams = (search: string): KioskUrlParams => {
	const params = new URLSearchParams(search);
	const rawEntity = params.get('entity')?.trim() ?? '';
	return {
		entityId: rawEntity === '' ? null : rawEntity,
		voiceEnabled: parseBoolParam(params.get('voice')),
		manualEnabled: parseBoolParam(params.get('manual'))
	};
};

/** Build a persistent station URL preserving unrelated query parameters (e.g. `kiosk`). */
export const buildKioskUrl = (
	currentHref: string,
	config: Readonly<{
		entityId: string | null;
		voiceEnabled: boolean;
		manualEnabled: boolean;
	}>
): string => {
	const url = new URL(currentHref, 'http://kiosk.local');
	if (config.entityId !== null && config.entityId !== '') {
		url.searchParams.set('entity', config.entityId);
	} else {
		url.searchParams.delete('entity');
	}
	url.searchParams.set('voice', config.voiceEnabled ? '1' : '0');
	url.searchParams.set('manual', config.manualEnabled ? '1' : '0');
	return `${url.pathname}${url.search}${url.hash}`;
};

/** Persist station parameters into the active browser URL via `history.replaceState`. */
export const syncKioskUrl = (
	config: Readonly<{
		entityId: string | null;
		voiceEnabled: boolean;
		manualEnabled: boolean;
	}>
): string | null => {
	if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') {
		return null;
	}
	const next = buildKioskUrl(window.location.href, config);
	Result.try(() => window.history.replaceState(window.history.state, '', next));
	return next;
};
