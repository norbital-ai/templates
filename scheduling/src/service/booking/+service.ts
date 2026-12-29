// Pure zero-runtime-dep booking request validation, preferred-provider checks, and intake mapping service.
import { normalizeSkill } from '../matching/+service.ts';
import { epochMs, type Point } from '../pool/+service.ts';

export type BookingValidationError =
	{ readonly kind: 'preferred_provider_required' } | { readonly kind: 'start_in_past' };

export function validateBookingRequest(input: {
	readonly preference: string;
	readonly providers: readonly string[];
	readonly start: string;
	readonly now: string;
}): { readonly ok: true } | { readonly ok: false; readonly error: BookingValidationError } {
	if (input.preference === 'preferred' && input.providers.length === 0) {
		return { ok: false, error: { kind: 'preferred_provider_required' } };
	}
	if (epochMs(input.start) <= epochMs(input.now)) {
		return { ok: false, error: { kind: 'start_in_past' } };
	}
	return { ok: true };
}

export type PreferredCheckError =
	| { readonly kind: 'provider_unavailable' }
	| { readonly kind: 'provider_lacks_skill'; readonly name: string };

export function validatePreferredProviders(
	preferred: readonly string[],
	providers: readonly {
		readonly id: string;
		readonly name: string;
		readonly skills: readonly string[];
	}[],
	serviceSkill: string
): { readonly ok: true } | { readonly ok: false; readonly error: PreferredCheckError } {
	const wantSkill = normalizeSkill(serviceSkill);
	for (const id of preferred) {
		const provider = providers.find((row) => row.id === id);
		if (provider === undefined) return { ok: false, error: { kind: 'provider_unavailable' } };
		if (!provider.skills.some((skill) => normalizeSkill(skill) === wantSkill)) {
			return { ok: false, error: { kind: 'provider_lacks_skill', name: provider.name } };
		}
	}
	return { ok: true };
}

export function requestIdFromUpdates(
	updates: readonly { readonly target: string | { readonly id: string } }[] | undefined
): string | undefined {
	const first = updates?.[0];
	if (first === undefined) return undefined;
	return typeof first.target === 'string' ? first.target : first.target.id;
}

/** Why a portal request was not booked, in words the desk reads: a refusal carries only its message key. */
const UNBOOKED: Readonly<Record<string, string>> = {
	'errors.no_provider_for_occurrence': 'No qualified provider is free at the requested time.',
	'errors.start_in_past': 'The requested time has passed.',
	'errors.customer_service_required': 'The service is no longer offered.',
	'errors.provider_unavailable': 'The preferred provider is no longer active.',
	'errors.provider_lacks_skill': 'The preferred provider no longer offers this service.',
	'errors.schedule_too_large': 'Too many appointments around the requested time to check at once.'
};

export const describeUnbookedReason = (messageKey: string): string =>
	UNBOOKED[messageKey] ?? messageKey;

export function preferredProvidersOf<P extends string>(
	preference: string,
	providers: readonly P[] | null | undefined
): readonly P[] {
	return preference === 'preferred' ? (providers ?? []) : [];
}

export function bookingValidationRefusal(error: BookingValidationError): {
	readonly message: 'errors.preferred_provider_required' | 'errors.start_in_past';
	readonly field: 'providers' | 'start';
} {
	return error.kind === 'preferred_provider_required'
		? { message: 'errors.preferred_provider_required', field: 'providers' }
		: { message: 'errors.start_in_past', field: 'start' };
}

export function resolveBookingPlace(
	input: {
		readonly address?: string | null | undefined;
		readonly location?: Point | null | undefined;
	},
	customer: {
		readonly address: string;
		readonly location: Point | null;
	}
): { readonly address: string; readonly location: Point | null } {
	return {
		address: input.address ?? customer.address,
		location: input.address === undefined ? customer.location : (input.location ?? null)
	};
}

export function buildBookingCreatePayload<
	B extends string,
	C extends string,
	S extends string,
	P extends string,
	Pref extends string,
	Rep extends string,
	A
>(input: {
	readonly id?: B | undefined;
	readonly customer: C;
	readonly service: S;
	readonly address: string;
	readonly location: Point | null;
	readonly preference: Pref;
	readonly repeat: Rep;
	readonly notes?: string | null | undefined;
	readonly preferred: readonly P[];
	readonly appointments: A[];
}) {
	return {
		...(input.id === undefined ? {} : { id: input.id }),
		customer: input.customer,
		service: input.service,
		address: input.address,
		location: input.location,
		preference: input.preference,
		repeat: input.repeat,
		...(input.notes === undefined ? {} : { notes: input.notes }),
		preferred_providers: input.preferred.map((provider, i) => ({ provider, rank: i + 1 })),
		appointments: input.appointments
	};
}

export function bookingTransactionOptions(
	updates: readonly { readonly target: string | { readonly id: string } }[] | undefined
): { readonly key?: string } {
	const requestId = requestIdFromUpdates(updates);
	return requestId === undefined ? {} : { key: `book:request:${requestId}` };
}

export function buildBookingInputFromRequest<
	C extends string,
	S extends string,
	P extends string,
	T extends string,
	R extends string
>(
	request: {
		readonly service: S;
		readonly address: string;
		readonly start: T;
		readonly repeat: R;
		readonly notes: string | null;
	},
	customer: {
		readonly id: C;
		readonly address: string;
		readonly location: Point | null;
	},
	quote:
		| {
				readonly provider: P | null;
				readonly location: Point | null;
		  }
		| undefined
) {
	const preferred: readonly P[] = quote?.provider == null ? [] : [quote.provider];
	const location =
		quote?.location ?? (customer.address === request.address ? customer.location : null);
	return {
		customer: customer.id,
		service: request.service,
		preference: preferred.length > 0 ? ('preferred' as const) : ('any' as const),
		...(preferred.length === 0 ? {} : { providers: preferred }),
		address: request.address,
		...(location === null ? {} : { location }),
		start: request.start,
		repeat: request.repeat,
		...(request.notes === null ? {} : { notes: request.notes })
	};
}
