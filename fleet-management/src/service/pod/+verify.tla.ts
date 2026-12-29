// Direct-import formal verification of Fleet Management `src/service/pod/+service.ts`.
// Proves POD verification precedence (duplicate > off_site > quantity_mismatch > unsigned > verified),
// cross-delivery photo duplicate detection, and delivery exception severity classification.
import {
	MAX_POD_DISTANCE_M,
	classifyDeliveryAlert,
	computePodDistanceMeters,
	evaluatePodStatus,
	isFlaggedPodStatus,
	selectCanonicalPhotoHash,
	type DeliveryStatus
} from './+service.ts';

type PhotoMode = 'unique' | 'self_reuse' | 'other_dup';
type EvidenceMode = 'valid' | 'off_site' | 'short_qty' | 'unsigned';

let deliveryStatus: DeliveryStatus = 'delivered';
let photoMode: PhotoMode = 'unique';
let evidenceMode: EvidenceMode = 'valid';

export function setPodCase(s: DeliveryStatus, p: PhotoMode, e: EvidenceMode) {
	deliveryStatus = s;
	photoMode = p;
	evidenceMode = e;
}

const DROP = { lat: 1.3, lng: 103.8 };
const FAR = { lat: 1.31, lng: 103.81 };

/** POD verification precedence, photo dedupe, and alert severity classification hold in every state. */
export function podVerificationPrecedenceSound() {
	const owners = new Map<string, ReadonlySet<string>>([
		['hash-dup', new Set(photoMode === 'other_dup' ? ['del-other'] : ['del-self'])]
	]);
	const selected = selectCanonicalPhotoHash({
		hashes: photoMode === 'unique' ? ['hash-new'] : ['hash-dup'],
		ownDeliveryId: 'del-self',
		ownersByHash: owners
	});
	if (selected.isDuplicate !== (photoMode === 'other_dup')) return false;

	const dist = computePodDistanceMeters(DROP, evidenceMode === 'off_site' ? FAR : DROP);
	if (dist === null) return false;
	if (evidenceMode === 'off_site' && dist <= MAX_POD_DISTANCE_M) return false;
	if (evidenceMode !== 'off_site' && dist !== 0) return false;

	const podStatus = evaluatePodStatus({
		status: deliveryStatus,
		orderedQty: '10.00',
		deliveredQty: evidenceMode === 'short_qty' ? '8.00' : '10.00',
		podSigned: evidenceMode !== 'unsigned',
		recipientName: evidenceMode === 'unsigned' ? null : 'Lim Wei',
		podDistanceM: dist,
		isDuplicatePhoto: selected.isDuplicate
	});

	if (deliveryStatus !== 'delivered' && deliveryStatus !== 'partial') {
		if (podStatus !== 'pending' || isFlaggedPodStatus(podStatus)) return false;
	} else if (photoMode === 'other_dup') {
		if (podStatus !== 'duplicate_photo' || !isFlaggedPodStatus(podStatus)) return false;
	} else if (evidenceMode === 'off_site') {
		if (podStatus !== 'off_site' || !isFlaggedPodStatus(podStatus)) return false;
	} else if (deliveryStatus === 'partial' || evidenceMode === 'short_qty') {
		if (podStatus !== 'quantity_mismatch' || !isFlaggedPodStatus(podStatus)) return false;
	} else if (evidenceMode === 'unsigned') {
		if (podStatus !== 'unsigned' || !isFlaggedPodStatus(podStatus)) return false;
	} else if (podStatus !== 'verified' || isFlaggedPodStatus(podStatus)) {
		return false;
	}

	const alert = classifyDeliveryAlert({
		deliveryNumber: 'DEL-2026-001',
		consigneeName: 'Harbor Depot',
		status: deliveryStatus,
		podVerificationStatus: podStatus,
		failureReason: deliveryStatus === 'failed' ? 'site_closed' : null
	});
	const expectCritical =
		deliveryStatus === 'failed' || podStatus === 'duplicate_photo' || podStatus === 'off_site';
	return (alert.severity === 'critical') === expectCritical;
}
