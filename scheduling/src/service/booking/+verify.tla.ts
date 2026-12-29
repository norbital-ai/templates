// Direct-import formal verification of Scheduling `src/service/booking/+service.ts`.
// Proves preferred-provider non-empty and skill/active validation, past-start rejection,
// request-to-booking input construction, idempotency key extraction, and unbooked reason mapping.
import {
	bookingTransactionOptions,
	bookingValidationRefusal,
	buildBookingCreatePayload,
	buildBookingInputFromRequest,
	describeUnbookedReason,
	preferredProvidersOf,
	requestIdFromUpdates,
	resolveBookingPlace,
	validateBookingRequest,
	validatePreferredProviders
} from './+service.ts';

type PrefMode =
	'any' | 'preferred_empty' | 'preferred_ok' | 'preferred_missing' | 'preferred_wrong_skill';
type StartRel = 'past' | 'future';
type QuoteKind = 'none' | 'with_provider' | 'with_location';

let prefMode: PrefMode = 'any';
let startRel: StartRel = 'future';
let quoteKind: QuoteKind = 'none';

export function setBookingCase(p: PrefMode, s: StartRel, q: QuoteKind) {
	prefMode = p;
	startRel = s;
	quoteKind = q;
}

/** Booking validation, preferred provider skill matching, and intake input mapping hold. */
export function bookingServiceContractsHold() {
	const preference = prefMode === 'any' ? 'any' : 'preferred';
	const preferred = preferredProvidersOf(
		preference,
		prefMode === 'preferred_empty'
			? []
			: prefMode === 'preferred_missing'
				? ['p_unknown']
				: prefMode === 'preferred_wrong_skill'
					? ['p2']
					: ['p1']
	);
	if (preference === 'any' && preferred.length !== 0) return false;
	const start = startRel === 'past' ? '2026-06-15T08:00:00Z' : '2026-06-15T10:00:00Z';
	const now = '2026-06-15T09:00:00Z';

	const reqCheck = validateBookingRequest({ preference, providers: preferred, start, now });
	if (prefMode === 'preferred_empty') {
		if (
			reqCheck.ok ||
			reqCheck.error.kind !== 'preferred_provider_required' ||
			bookingValidationRefusal(reqCheck.error).field !== 'providers'
		)
			return false;
	} else if (startRel === 'past') {
		if (
			reqCheck.ok ||
			reqCheck.error.kind !== 'start_in_past' ||
			bookingValidationRefusal(reqCheck.error).field !== 'start'
		)
			return false;
	} else if (!reqCheck.ok) {
		return false;
	}

	const providers = [
		{ id: 'p1', name: 'Alice', skills: ['Deep Clean'] },
		{ id: 'p2', name: 'Bob', skills: ['Plumbing'] }
	];
	const prefCheck = validatePreferredProviders(preferred, providers, '  deep   clean ');
	if (prefMode === 'preferred_missing') {
		if (prefCheck.ok || prefCheck.error.kind !== 'provider_unavailable') return false;
	} else if (prefMode === 'preferred_wrong_skill') {
		if (prefCheck.ok || prefCheck.error.kind !== 'provider_lacks_skill') return false;
	} else if (!prefCheck.ok) {
		return false;
	}

	if (requestIdFromUpdates(undefined) !== undefined) return false;
	if (requestIdFromUpdates([{ target: 'req_1' }]) !== 'req_1') return false;
	if (requestIdFromUpdates([{ target: { id: 'req_2' } }]) !== 'req_2') return false;
	if (bookingTransactionOptions(undefined).key !== undefined) return false;
	if (bookingTransactionOptions([{ target: 'req_1' }]).key !== 'book:request:req_1') return false;

	const placeFallback = resolveBookingPlace(
		{},
		{ address: '10 Main St', location: { lat: 1.3, lng: 103.8 } }
	);
	if (placeFallback.address !== '10 Main St' || placeFallback.location?.lat !== 1.3) return false;
	const placeOverride = resolveBookingPlace(
		{ address: '20 Oak Ave', location: null },
		{ address: '10 Main St', location: { lat: 1.3, lng: 103.8 } }
	);
	if (placeOverride.address !== '20 Oak Ave' || placeOverride.location !== null) return false;

	const payload = buildBookingCreatePayload({
		id: quoteKind === 'none' ? undefined : 'bk_1',
		customer: 'c1',
		service: 'svc_1',
		address: placeFallback.address,
		location: placeFallback.location,
		preference,
		repeat: 'once',
		notes: quoteKind === 'with_location' ? 'Ring bell' : undefined,
		preferred,
		appointments: []
	});
	if (payload.preferred_providers.length !== preferred.length) return false;
	if (preferred.length > 0 && payload.preferred_providers[0]?.rank !== 1) return false;
	if (quoteKind === 'none' && 'id' in payload) return false;
	if (quoteKind !== 'none' && payload.id !== 'bk_1') return false;

	if (describeUnbookedReason('errors.start_in_past') === 'errors.start_in_past') return false;
	if (describeUnbookedReason('custom.msg') !== 'custom.msg') return false;

	const built = buildBookingInputFromRequest(
		{
			service: 'svc_1',
			address: '10 Main St',
			start,
			repeat: 'once',
			notes: null
		},
		{ id: 'c1', address: '10 Main St', location: { lat: 1.3, lng: 103.8 } },
		quoteKind === 'none'
			? undefined
			: quoteKind === 'with_provider'
				? { provider: 'p1', location: null }
				: { provider: null, location: { lat: 1.4, lng: 103.9 } }
	);
	if (quoteKind === 'with_provider' && built.preference !== 'preferred') return false;
	if (quoteKind !== 'with_provider' && built.preference !== 'any') return false;
	if (quoteKind === 'with_location' && built.location?.lat !== 1.4) return false;
	if (quoteKind === 'none' && built.location?.lat !== 1.3) return false;
	return true;
}
