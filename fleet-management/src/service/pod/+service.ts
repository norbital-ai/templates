// Pure zero-runtime-dep proof-of-delivery verification, photo deduplication, and delivery exception service.
import { DECIMAL_ZERO, cmpDecimal } from '@norbital-ai/fuselage/pure';
import { haversineMeters, toScaledDecimal, type GeoPoint } from '../geo/+service.ts';

export const MAX_POD_DISTANCE_M = 300;

export type DeliveryStatus =
	'pending' | 'en_route' | 'arrived' | 'delivered' | 'partial' | 'failed';

export type PodStatus =
	'pending' | 'verified' | 'off_site' | 'unsigned' | 'quantity_mismatch' | 'duplicate_photo';

export function evaluatePodStatus(args: {
	readonly status: DeliveryStatus;
	readonly orderedQty: string;
	readonly deliveredQty: string | null;
	readonly podSigned: boolean;
	readonly recipientName: string | null;
	readonly podDistanceM: number | null;
	readonly isDuplicatePhoto: boolean;
}): PodStatus {
	if (args.status !== 'delivered' && args.status !== 'partial') return 'pending';
	if (args.isDuplicatePhoto) return 'duplicate_photo';
	if (args.podDistanceM != null && args.podDistanceM > MAX_POD_DISTANCE_M) return 'off_site';
	const ordered = toScaledDecimal(args.orderedQty, DECIMAL_ZERO);
	const delivered =
		args.deliveredQty != null ? toScaledDecimal(args.deliveredQty, DECIMAL_ZERO) : ordered;
	if (args.status === 'partial' || cmpDecimal(delivered, ordered) !== 0) {
		return 'quantity_mismatch';
	}
	if (!args.podSigned || !args.recipientName || args.recipientName.trim() === '') {
		return 'unsigned';
	}
	return 'verified';
}

export function computePodDistanceMeters(
	dropOff: GeoPoint,
	podLocation: GeoPoint | null | undefined
): number | null {
	return podLocation != null ? Math.round(haversineMeters(dropOff, podLocation)) : null;
}

export function selectCanonicalPhotoHash(args: {
	readonly hashes: readonly string[];
	readonly ownDeliveryId: string;
	readonly ownersByHash: ReadonlyMap<string, ReadonlySet<string>>;
}): { readonly hash: string | null; readonly isDuplicate: boolean } {
	const cleaned = args.hashes.map((h) => h.trim()).filter((h) => h !== '');
	if (cleaned.length === 0) return { hash: null, isDuplicate: false };
	for (const h of cleaned) {
		const owners = args.ownersByHash.get(h);
		if (owners !== undefined && [...owners].some((id) => id !== args.ownDeliveryId)) {
			return { hash: h, isDuplicate: true };
		}
	}
	return { hash: cleaned[0] ?? null, isDuplicate: false };
}

export function isFlaggedPodStatus(status: PodStatus): boolean {
	return (
		status === 'off_site' ||
		status === 'unsigned' ||
		status === 'quantity_mismatch' ||
		status === 'duplicate_photo'
	);
}

export function classifyDeliveryAlert(args: {
	readonly deliveryNumber: string;
	readonly consigneeName: string;
	readonly status: DeliveryStatus;
	readonly podVerificationStatus: PodStatus;
	readonly failureReason: string | null;
}): { readonly severity: 'warning' | 'critical'; readonly summary: string } {
	const isCritical =
		args.status === 'failed' ||
		args.podVerificationStatus === 'duplicate_photo' ||
		args.podVerificationStatus === 'off_site';
	const reason =
		args.status === 'failed'
			? `failed (${args.failureReason ?? 'unspecified'})`
			: `POD flagged: ${args.podVerificationStatus.replaceAll('_', ' ')}`;
	return {
		severity: isCritical ? 'critical' : 'warning',
		summary: `${args.deliveryNumber} (${args.consigneeName}) - ${reason}.`
	};
}
