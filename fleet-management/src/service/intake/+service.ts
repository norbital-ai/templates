// Pure zero-runtime-dep fleet inbound message filtering, lookup normalization, and write planning service.
import type { FileRef, Id, Instant, WriteInput } from '@norbital-ai/fuselage';
import { formatDecimal } from '../geo/+service.ts';
import { selectCanonicalPhotoHash } from '../pod/+service.ts';

export const READABLE_MIME = /^(application\/pdf|image\/|text\/)/;
export const POD_PHOTO_MIME = /^(image\/|application\/pdf$)/;
export const MAX_SINGLE_MODE_FILES = 16;
const MAX_SNIPPET_LEN = 140;

const TRIVIAL_CHATTER =
	/^(?:ok|okay|k|kk|thanks|thank you|thx|ty|roger|copy|copy that|noted|yes|no|yep|nope|sure|got it|will do|received|👍+|👌+|🙏+)[.!?\s]*$/i;

export function isTrivialChatter(text: string, readableFileCount: number): boolean {
	if (readableFileCount > 0) return false;
	const cleaned = text.replace(/\s+/g, ' ').trim();
	if (cleaned === '') return true;
	return TRIVIAL_CHATTER.test(cleaned);
}

export function filterPodPhotoFiles(files: readonly FileRef[]): readonly FileRef[] {
	return files.filter((f) => POD_PHOTO_MIME.test(f.mime));
}

export function appendPodPhotos(
	existing: readonly FileRef[] | null | undefined,
	added: readonly FileRef[]
): readonly FileRef[] {
	const seen = new Set<string>();
	const merged: FileRef[] = [];
	for (const file of [...(existing ?? []), ...added]) {
		if (seen.has(file.id)) continue;
		seen.add(file.id);
		merged.push(file);
	}
	return merged;
}

export function messageSnippet(text: string, attachmentCount: number): string {
	const cleaned = text.replace(/\s+/g, ' ').trim();
	if (cleaned !== '') {
		return cleaned.length > MAX_SNIPPET_LEN ? `${cleaned.slice(0, MAX_SNIPPET_LEN - 1)}…` : cleaned;
	}
	if (attachmentCount === 1) return '[1 attachment]';
	return attachmentCount > 1 ? `[${attachmentCount} attachments]` : '[empty message]';
}

export function senderLabelOf(
	msg: { readonly sender_name: string | null; readonly sender: string | null },
	senderDriver: { readonly full_name: string } | undefined
): string {
	if (senderDriver) return senderDriver.full_name;
	if (msg.sender_name && msg.sender_name.trim() !== '') return msg.sender_name.trim();
	if (msg.sender && msg.sender.trim() !== '') return msg.sender.trim();
	return 'unknown sender';
}

export function readEmailSubject(email: unknown): string | null {
	if (typeof email !== 'object' || email === null || Array.isArray(email)) return null;
	if (!('subject' in email)) return null;
	const subj = email.subject;
	return typeof subj === 'string' && subj.trim() !== '' ? subj.trim() : null;
}

export const caseVariants = (keys: readonly (string | null | undefined)[]): readonly string[] => [
	...new Set(
		keys.flatMap((k) => {
			const trimmed = k?.trim() ?? '';
			return trimmed === '' ? [] : [trimmed, trimmed.toUpperCase(), trimmed.toLowerCase()];
		})
	)
];

export const phoneKeys = (sender: string | null): readonly string[] => {
	const digits = (sender ?? '').replace(/\D/g, '');
	return digits.length >= 6 ? [digits, digits.slice(-8)] : [];
};

export type SenderDriverRow = {
	readonly id: Id<'drivers'>;
	readonly full_name: string;
	readonly phone_key: string | null;
	readonly email: string | null;
};

export function matchSenderDriver<D extends SenderDriverRow>(
	sender: string | null,
	drivers: readonly D[]
): D | undefined {
	const own = new Set(phoneKeys(sender));
	const email = sender?.toLowerCase() ?? null;
	return drivers.find(
		(d) => (d.phone_key != null && own.has(d.phone_key)) || (d.email != null && d.email === email)
	);
}

export type PodExtraction = {
	readonly category: 'pod';
	readonly delivery_number?: string | null;
	readonly do_reference?: string | null;
	readonly summary: string;
	readonly delivery_status: 'delivered' | 'partial' | 'failed';
	readonly recipient_name?: string | null;
	readonly pod_signed?: boolean | null;
	readonly delivered_qty?: number | null;
	readonly failure_reason?:
		| 'recipient_absent'
		| 'wrong_address'
		| 'refused_damaged'
		| 'refused_wrong_item'
		| 'site_closed'
		| 'other'
		| null;
};

export type InspectionExtraction = {
	readonly category: 'inspection';
	readonly vehicle_plate?: string | null;
	readonly summary: string;
	readonly odometer_km?: number | null;
	readonly cost_amount?: number | null;
	readonly inspection_result: 'pass' | 'minor_defect' | 'critical_defect';
	readonly defect_notes?: string | null;
};

export type MaintenanceExtraction = {
	readonly category: 'maintenance';
	readonly vehicle_plate?: string | null;
	readonly summary: string;
	readonly odometer_km?: number | null;
	readonly cost_amount?: number | null;
	readonly service_type: 'preventive' | 'corrective' | 'tyre' | 'body' | 'statutory_inspection';
	readonly vendor_name?: string | null;
	readonly invoice_ref?: string | null;
};

export type FuelExtraction = {
	readonly category: 'fuel';
	readonly vehicle_plate?: string | null;
	readonly summary: string;
	readonly odometer_km?: number | null;
	readonly cost_amount?: number | null;
	readonly fuel_liters?: number | null;
	readonly station_name?: string | null;
};

export type IncidentExtraction = {
	readonly category: 'incident';
	readonly vehicle_plate?: string | null;
	readonly summary: string;
	readonly odometer_km?: number | null;
	readonly cost_amount?: number | null;
	readonly incident_type: 'traffic_summons' | 'accident' | 'breakdown' | 'cargo_damage';
	readonly reference_no?: string | null;
	readonly authority_or_insurer?: string | null;
};

export type VehicleLogExtraction =
	InspectionExtraction | MaintenanceExtraction | FuelExtraction | IncidentExtraction;

export type ActionableExtraction = PodExtraction | VehicleLogExtraction;

export type ClassifiedFleetMessage = {
	readonly msg: {
		readonly id: Id<'sys_message'>;
		readonly sender: string | null;
		readonly sender_name: string | null;
		readonly source_at: Instant | null;
		readonly created_at: Instant;
	};
	readonly attachments: readonly FileRef[];
	readonly bodyText: string;
	readonly senderDriver: { readonly id: Id<'drivers'>; readonly full_name: string } | undefined;
	readonly out: ActionableExtraction;
};

export function collectIntakeLookupKeys(classified: readonly ClassifiedFleetMessage[]): {
	readonly plateKeys: readonly string[];
	readonly numberKeys: readonly string[];
	readonly referenceKeys: readonly string[];
	readonly driverIds: readonly Id<'drivers'>[];
} {
	const plates: string[] = [];
	const numbers: string[] = [];
	const references: string[] = [];
	const driverIds: Id<'drivers'>[] = [];
	for (const { out, senderDriver } of classified) {
		if (out.category === 'pod') {
			if (out.delivery_number != null) numbers.push(out.delivery_number);
			if (out.do_reference != null) references.push(out.do_reference);
		} else {
			if (out.vehicle_plate != null) plates.push(out.vehicle_plate);
			if (senderDriver !== undefined) driverIds.push(senderDriver.id);
		}
	}
	return {
		plateKeys: caseVariants(plates),
		numberKeys: caseVariants(numbers),
		referenceKeys: caseVariants(references),
		driverIds: [...new Set(driverIds)]
	};
}

export function buildVehicleLogDetails(out: VehicleLogExtraction) {
	switch (out.category) {
		case 'inspection':
			return {
				kind: 'inspection' as const,
				inspection_result: out.inspection_result,
				...(out.defect_notes ? { defect_notes: out.defect_notes } : {})
			};
		case 'maintenance':
			return {
				kind: 'maintenance' as const,
				service_type: out.service_type,
				...(out.vendor_name ? { vendor_name: out.vendor_name } : {}),
				...(out.invoice_ref ? { invoice_ref: out.invoice_ref } : {})
			};
		case 'fuel':
			return {
				kind: 'fuel' as const,
				...(out.fuel_liters != null ? { fuel_liters: out.fuel_liters } : {}),
				...(out.station_name ? { station_name: out.station_name } : {})
			};
		case 'incident':
			return {
				kind: 'incident' as const,
				incident_type: out.incident_type,
				...(out.reference_no ? { reference_no: out.reference_no } : {}),
				...(out.authority_or_insurer ? { authority_or_insurer: out.authority_or_insurer } : {})
			};
	}
}

export type IntakeVehicleRow = {
	readonly id: Id<'vehicles'>;
	readonly registration_no: string;
	readonly driver_id: Id<'drivers'> | null;
};

export type IntakeDeliveryRow = {
	readonly id: Id<'deliveries'>;
	readonly revision: number;
	readonly delivery_number: string;
	readonly do_reference: string | null;
	readonly pod_photos: readonly FileRef[] | null;
	readonly route_id: { readonly driver_id: Id<'drivers'> | null } | null;
};

export type PlannedPodUpdate = WriteInput<'deliveries.update'>[number];
export type PlannedLogCreate = WriteInput<'vehicle_logs.create'>[number];
export type PlannedExceptionAlert = WriteInput<'fleet_alerts.create'>[number];

export function planClassifiedFleetWrites(args: {
	readonly classified: readonly ClassifiedFleetMessage[];
	readonly vehicles: readonly IntakeVehicleRow[];
	readonly deliveries: readonly IntakeDeliveryRow[];
	readonly shaByFileId: ReadonlyMap<string, string>;
	readonly initialOwnersByHash: ReadonlyMap<string, ReadonlySet<string>>;
}): {
	readonly podUpdates: readonly PlannedPodUpdate[];
	readonly logCreates: readonly PlannedLogCreate[];
	readonly alertCreates: readonly PlannedExceptionAlert[];
} {
	const vehicleByPlate = new Map(
		args.vehicles.map((v) => [v.registration_no.trim().toUpperCase(), v])
	);
	const vehicleByDriver = new Map<string, IntakeVehicleRow>();
	for (const v of args.vehicles) {
		if (v.driver_id != null && !vehicleByDriver.has(v.driver_id)) {
			vehicleByDriver.set(v.driver_id, v);
		}
	}

	const ownersByHash = new Map<string, Set<string>>();
	for (const [hash, owners] of args.initialOwnersByHash) {
		ownersByHash.set(hash, new Set(owners));
	}

	const podByDelivery = new Map<Id<'deliveries'>, PlannedPodUpdate>();
	const logCreates: PlannedLogCreate[] = [];
	const alertCreates: PlannedExceptionAlert[] = [];

	for (const { msg, attachments, bodyText, senderDriver, out } of args.classified) {
		const occurredAt = msg.source_at ?? msg.created_at;
		const senderLabel = senderLabelOf(msg, senderDriver);
		const snippet = messageSnippet(bodyText, attachments.length);

		if (senderDriver === undefined) {
			alertCreates.push({
				alert_type: 'delivery_exception',
				severity: 'warning',
				recorded_at: occurredAt,
				summary: `Unrecognized sender for inbound ${out.category} message (from ${senderLabel}): "${snippet}". Review and file manually.`
			});
			continue;
		}

		if (out.category === 'pod') {
			const targetDelivery = args.deliveries.find(
				(d) =>
					(out.delivery_number != null &&
						d.delivery_number.toUpperCase() === out.delivery_number.trim().toUpperCase()) ||
					(out.do_reference != null &&
						d.do_reference != null &&
						d.do_reference.toUpperCase() === out.do_reference.trim().toUpperCase())
			);
			if (!targetDelivery) {
				const refParts = [out.delivery_number, out.do_reference]
					.filter((v): v is string => v != null && v.trim() !== '')
					.join(' / ');
				const refLabel = refParts !== '' ? `, ref ${refParts}` : '';
				alertCreates.push({
					driver_id: senderDriver.id,
					alert_type: 'delivery_exception',
					severity: 'warning',
					recorded_at: occurredAt,
					summary: `Unmatched inbound POD message (from ${senderLabel}${refLabel}): "${snippet}". Review and file manually.`
				});
				continue;
			}
			if (targetDelivery.route_id?.driver_id !== senderDriver.id) {
				alertCreates.push({
					driver_id: senderDriver.id,
					alert_type: 'delivery_exception',
					severity: 'warning',
					recorded_at: occurredAt,
					summary: `Unassigned driver for inbound POD on ${targetDelivery.delivery_number} (from ${senderLabel}): "${snippet}". Review and file manually.`
				});
				continue;
			}

			const validPodFiles = filterPodPhotoFiles(attachments);
			const mergedPhotos =
				validPodFiles.length > 0 ? appendPodPhotos(targetDelivery.pod_photos, validPodFiles) : null;
			const fileHashes = validPodFiles.flatMap((f) => {
				const h = args.shaByFileId.get(f.id);
				return h ? [h] : [];
			});
			const { hash: photoSha } = selectCanonicalPhotoHash({
				hashes: fileHashes,
				ownDeliveryId: targetDelivery.id,
				ownersByHash
			});
			if (photoSha !== null) {
				const set = ownersByHash.get(photoSha) ?? new Set<string>();
				set.add(targetDelivery.id);
				ownersByHash.set(photoSha, set);
			}

			podByDelivery.set(targetDelivery.id, {
				target: { id: targetDelivery.id, revision: targetDelivery.revision },
				set: {
					status: out.delivery_status,
					...(out.recipient_name ? { recipient_name: out.recipient_name } : {}),
					pod_signed: out.pod_signed ?? false,
					pod_captured_at: occurredAt,
					...(out.delivered_qty != null
						? { delivered_qty: formatDecimal(out.delivered_qty, 2) }
						: {}),
					...(out.failure_reason ? { failure_reason: out.failure_reason } : {}),
					...(mergedPhotos !== null ? { pod_photos: mergedPhotos } : {}),
					...(photoSha !== null ? { pod_photo_sha256: photoSha } : {}),
					source_message_id: msg.id,
					notes: out.summary
				}
			});
			continue;
		}

		const vehicle =
			(out.vehicle_plate
				? vehicleByPlate.get(out.vehicle_plate.trim().toUpperCase())
				: undefined) ?? vehicleByDriver.get(senderDriver.id);
		if (!vehicle) {
			const plateLabel =
				out.vehicle_plate && out.vehicle_plate.trim() !== ''
					? `, plate ${out.vehicle_plate.trim()}`
					: '';
			alertCreates.push({
				driver_id: senderDriver.id,
				alert_type: 'delivery_exception',
				severity: 'warning',
				recorded_at: occurredAt,
				summary: `Unmatched inbound ${out.category} message (from ${senderLabel}${plateLabel}): "${snippet}". Review and file manually.`
			});
			continue;
		}

		logCreates.push({
			kind: out.category,
			vehicle_id: vehicle.id,
			...(out.category !== 'incident' ? { driver_id: senderDriver.id } : {}),
			occurred_at: occurredAt,
			...(out.odometer_km != null ? { odometer_km: formatDecimal(out.odometer_km, 1) } : {}),
			summary: out.summary,
			...(out.cost_amount != null ? { cost: formatDecimal(out.cost_amount, 2) } : {}),
			details: buildVehicleLogDetails(out),
			...(attachments.length > 0 ? { attachments } : {}),
			source_message_id: msg.id
		});
	}

	return {
		podUpdates: [...podByDelivery.values()],
		logCreates,
		alertCreates
	};
}

export function buildUnreadIntakeAlert(
	open:
		| {
				readonly id: Id<'fleet_alerts'>;
				readonly revision: number;
				readonly occurrence_count: number;
		  }
		| undefined,
	unread: { readonly count: number; readonly at: Instant; readonly latest: string }
):
	| {
			readonly kind: 'create';
			readonly alert: {
				readonly alert_type: 'message_intake';
				readonly severity: 'warning';
				readonly recorded_at: Instant;
				readonly occurrence_count: number;
				readonly ended_at: Instant;
				readonly summary: string;
			};
	  }
	| {
			readonly kind: 'update';
			readonly update: {
				readonly target: { readonly id: Id<'fleet_alerts'>; readonly revision: number };
				readonly set: {
					readonly occurrence_count: number;
					readonly ended_at: Instant;
					readonly summary: string;
				};
			};
	  } {
	const count = (open?.occurrence_count ?? 0) + unread.count;
	const noun = count === 1 ? 'driver message' : 'driver messages';
	const found = {
		occurrence_count: count,
		ended_at: unread.at,
		summary: `${count} ${noun} could not be read: file by hand. Latest ${unread.latest}.`
	};
	if (open === undefined) {
		return {
			kind: 'create',
			alert: {
				alert_type: 'message_intake',
				severity: 'warning',
				recorded_at: unread.at,
				...found
			}
		};
	}
	return {
		kind: 'update',
		update: {
			target: { id: open.id, revision: open.revision },
			set: found
		}
	};
}
