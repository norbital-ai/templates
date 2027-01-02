// Direct-import formal verification of Fleet Management `src/service/intake/+service.ts`.
// Proves chatter filtering, MIME photo filtering & dedupe, sender/phone matching, lookup key expansion,
// vehicle/delivery routing vs unmatched exception alerts, and unread failure rollup alerts.
import { Instant, type FileRef, type Id } from '@norbital-ai/fuselage/pure';
import {
	appendPodPhotos,
	buildUnreadIntakeAlert,
	buildVehicleLogDetails,
	caseVariants,
	collectIntakeLookupKeys,
	filterPodPhotoFiles,
	isTrivialChatter,
	matchSenderDriver,
	messageSnippet,
	phoneKeys,
	planClassifiedFleetWrites,
	readEmailSubject,
	senderLabelOf,
	type ClassifiedFleetMessage
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};
const isTestFileRef = (u: {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
}): u is FileRef => u.id.length > 0;
const testFileRef = (id: string, name: string, mime: string): FileRef => {
	const raw = { id, name, mime };
	if (!isTestFileRef(raw)) throw new RangeError('Empty file id');
	return raw;
};

type CategoryMode = 'pod' | 'fuel' | 'inspection' | 'maintenance' | 'incident';
type MatchMode = 'matched' | 'unmatched' | 'unrecognized_sender' | 'wrong_driver';

let categoryMode: CategoryMode = 'pod';
let matchMode: MatchMode = 'matched';
let hasOpenUnread = false;

export function setIntakeCase(c: CategoryMode, m: MatchMode, openUnread: boolean) {
	categoryMode = c;
	matchMode = m;
	hasOpenUnread = openUnread;
}

const NOW = Instant.make('2026-04-10T09:00:00.000Z');
const IMG_FILE = testFileRef('f1', 'pod.jpg', 'image/jpeg');
const TXT_FILE = testFileRef('f2', 'note.txt', 'text/plain');

/** Inbound message pre-filtering, lookup keys, write planning, and unread alert rollups stay sound. */
export function fleetMessageIntakeSound() {
	if (!isTrivialChatter('ok!', 0) || isTrivialChatter('ok!', 1)) return false;
	if (isTrivialChatter('Delivered DO-100', 0)) return false;

	const photos = filterPodPhotoFiles([IMG_FILE, TXT_FILE]);
	if (photos.length !== 1 || photos[0]?.id !== 'f1') return false;
	const deduped = appendPodPhotos([IMG_FILE], [IMG_FILE]);
	if (deduped.length !== 1) return false;

	if (messageSnippet('', 1) !== '[1 attachment]') return false;
	if (readEmailSubject({ subject: '  Invoice  ' }) !== 'Invoice') return false;
	if (readEmailSubject(null) !== null) return false;

	const variants = caseVariants(['Sgx1']);
	if (!variants.includes('SGX1') || !variants.includes('sgx1')) return false;
	const pKeys = phoneKeys('+65 9123 4567');
	if (!pKeys.includes('91234567')) return false;

	const drvId = testId<'drivers'>('d1');
	const otherDrvId = testId<'drivers'>('d2');
	const vehId = testId<'vehicles'>('v1');
	const delId = testId<'deliveries'>('del1');
	const msgId = testId<'sys_message'>('m1');
	const alertId = testId<'fleet_alerts'>('a1');

	const driver = matchSenderDriver('+65 9123 4567', [
		{ id: drvId, full_name: 'Tan Wei', phone_key: '91234567', email: 'tan@fleet.test' }
	]);
	if (driver?.id !== drvId) return false;
	if (senderLabelOf({ sender_name: null, sender: '+6591234567' }, driver) !== 'Tan Wei') {
		return false;
	}

	const isUnmatchedTarget = matchMode === 'unmatched';
	const out =
		categoryMode === 'pod'
			? {
					category: 'pod' as const,
					delivery_number: isUnmatchedTarget ? 'DEL-999' : 'DEL-1',
					summary: 'Delivered at gate',
					delivery_status: 'delivered' as const,
					pod_signed: true,
					delivered_qty: 5
				}
			: categoryMode === 'fuel'
				? {
						category: 'fuel' as const,
						vehicle_plate: isUnmatchedTarget ? 'UNKNOWN' : 'SGX1',
						summary: 'Diesel fill',
						fuel_liters: 40
					}
				: categoryMode === 'inspection'
					? {
							category: 'inspection' as const,
							vehicle_plate: isUnmatchedTarget ? 'UNKNOWN' : 'SGX1',
							summary: 'Pre-trip check',
							inspection_result: 'pass' as const
						}
					: categoryMode === 'maintenance'
						? {
								category: 'maintenance' as const,
								vehicle_plate: isUnmatchedTarget ? 'UNKNOWN' : 'SGX1',
								summary: 'Tyre swap',
								service_type: 'tyre' as const
							}
						: {
								category: 'incident' as const,
								vehicle_plate: isUnmatchedTarget ? 'UNKNOWN' : 'SGX1',
								summary: 'Parking ticket',
								incident_type: 'traffic_summons' as const
							};

	if (out.category !== 'pod') {
		const details = buildVehicleLogDetails(out);
		if (details.kind !== out.category) return false;
	}

	const item: ClassifiedFleetMessage = {
		msg: {
			id: msgId,
			sender: '+65 9123 4567',
			sender_name: 'Tan',
			source_at: NOW,
			created_at: NOW
		},
		attachments: [IMG_FILE, TXT_FILE],
		bodyText: 'Update',
		senderDriver: matchMode === 'unrecognized_sender' ? undefined : driver,
		out
	};
	const keys = collectIntakeLookupKeys([item]);
	if (categoryMode === 'pod' && keys.numberKeys.length === 0) return false;
	if (categoryMode !== 'pod' && keys.plateKeys.length === 0) return false;

	const planned = planClassifiedFleetWrites({
		classified: [item],
		vehicles: [{ id: vehId, registration_no: 'SGX1', driver_id: isUnmatchedTarget ? null : drvId }],
		deliveries: [
			{
				id: delId,
				revision: 1,
				delivery_number: 'DEL-1',
				do_reference: null,
				pod_photos: [],
				route_id: { driver_id: matchMode === 'wrong_driver' ? otherDrvId : drvId }
			}
		],
		shaByFileId: new Map([['f1', 'sha-abc']]),
		initialOwnersByHash: new Map()
	});

	if (
		matchMode === 'unmatched' ||
		matchMode === 'unrecognized_sender' ||
		(matchMode === 'wrong_driver' && categoryMode === 'pod')
	) {
		if (
			planned.alertCreates.length !== 1 ||
			planned.podUpdates.length !== 0 ||
			planned.logCreates.length !== 0
		) {
			return false;
		}
	} else if (categoryMode === 'pod') {
		if (
			planned.podUpdates.length !== 1 ||
			planned.podUpdates[0]?.set.pod_photo_sha256 !== 'sha-abc'
		) {
			return false;
		}
	} else {
		if (planned.logCreates.length !== 1 || planned.logCreates[0]?.kind !== categoryMode) {
			return false;
		}
		if (categoryMode === 'incident' && planned.logCreates[0]?.driver_id !== undefined) {
			return false;
		}
	}

	const unreadAlert = buildUnreadIntakeAlert(
		hasOpenUnread ? { id: alertId, revision: 2, occurrence_count: 3 } : undefined,
		{ count: 1, at: NOW, latest: 'from Tan' }
	);
	if (hasOpenUnread) {
		return unreadAlert.kind === 'update' && unreadAlert.update.set.occurrence_count === 4;
	}
	return unreadAlert.kind === 'create' && unreadAlert.alert.occurrence_count === 1;
}
