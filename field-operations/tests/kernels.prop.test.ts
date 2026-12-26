import { Instant, type FileRef, type Id, type ImageFacts, type Point } from '@norbital-ai/fuselage';
import { file_ref } from '@norbital-ai/fuselage/page';
import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { memberByContact, senderName } from '../src/lib/dispatch.js';
import {
	buildHandoverFiles,
	csv,
	JOB_CSV_COLUMNS,
	PHOTO_CSV_COLUMNS
} from '../src/lib/handover.js';
import {
	haversineMeters,
	hexToBinaryEmbedding,
	imageFlags,
	l2Distance,
	photoSourceKey,
	SITE_LOCATION_TOLERANCE_M
} from '../src/lib/photo-integrity.js';
import { normalizeSitePlace, siteKey } from '../src/lib/site-key.js';
import {
	judge,
	matchBatchDuplicates,
	MAX_CANDIDATES,
	MAX_INFERENCE_IMAGE_BYTES,
	MAX_INFERENCE_IMAGES,
	nextRetrySlot,
	nominate,
	SCENE_MIN_DISTINCTIVENESS,
	selectInferencePhotos,
	type BatchDuplicateItem,
	type InspectedReviewPhoto,
	type ReviewPhoto
} from '../src/lib/suspicion-kernel.js';
import { planWorkOrderImport, type WorkOrder } from '../src/lib/work-order-sheet.js';
import { fixtureId, present } from './test-runtime.js';

const SEED = 20260925;
const RUNS = 40;

const Postal = Schema.Int.check(Schema.isBetween({ minimum: 100000, maximum: 999999 }));
const FloorNum = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 45 }));
const UnitNum = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999 }));
const Lat = Schema.Finite.check(Schema.isBetween({ minimum: -89.9, maximum: 89.9 }));
const Lng = Schema.Finite.check(Schema.isBetween({ minimum: -179.9, maximum: 179.9 }));
const StreetWord = Schema.Literals(['Avenue', 'Road', 'Street', 'Block', 'Drive']);
const ShortWord: Record<typeof StreetWord.Type, string> = {
	Avenue: 'Ave',
	Road: 'Rd',
	Street: 'St',
	Block: 'Blk',
	Drive: 'Dr'
};

it.prop(
	'siteKey is idempotent, preserves embedded units, and equates abbreviations and postal spellings',
	{
		postal: Postal,
		floor: FloorNum,
		unit: UnitNum,
		basement: Schema.Boolean,
		word: StreetWord
	},
	({ postal, floor, unit, basement, word }) => {
		const rawUnit = basement
			? `#B${(floor % 3) + 1}-${String(unit).padStart(2, '0')}`
			: `#${floor}-${String(unit).padStart(2, '0')}`;
		const paddedUnit = basement
			? rawUnit
			: `#${String(floor).padStart(2, '0')}-${String(unit).padStart(2, '0')}`;
		const longAddr = `12 Sample ${word} ${rawUnit}, Singapore ${postal}`;
		const shortAddr = `12 Sample ${ShortWord[word]}, S${postal}`;
		const expected = `${postal}${paddedUnit}`;
		expect(siteKey(longAddr, null)).toBe(expected);
		expect(siteKey(shortAddr, rawUnit)).toBe(expected);
		expect(siteKey(shortAddr, paddedUnit.slice(1))).toBe(expected);

		const place = normalizeSitePlace({ address: longAddr, location: { lat: 1.34, lng: 103.8 } });
		expect(place.site_key).toBe(expected);
		expect(place.address).not.toContain(rawUnit);
		expect(place.unit_number).toBe(rawUnit);
		expect(
			normalizeSitePlace({
				address: place.address,
				unit_number: place.unit_number,
				location: { lat: 1.34, lng: 103.8 }
			})
		).toEqual(place);
	},
	{ arbitrary: { seed: SEED, runs: RUNS } }
);

it.prop(
	'siteKey uses postal code precedence and explicit unit overrides embedded unit',
	{
		postal: Postal,
		floorA: FloorNum,
		floorB: FloorNum,
		unitA: UnitNum,
		unitB: UnitNum
	},
	({ postal, floorA, floorB, unitA, unitB }) => {
		const embedded = `#${floorA}-${String(unitA).padStart(2, '0')}`;
		const explicit = `#${floorB}-${String(unitB).padStart(2, '0')}`;
		const key = siteKey(`8 Marina View ${embedded}, Singapore ${postal}`, explicit);
		expect(key).toBe(
			`${postal}#${String(floorB).padStart(2, '0')}-${String(unitB).padStart(2, '0')}`
		);
	},
	{ arbitrary: { seed: SEED + 1, runs: RUNS } }
);

it.prop(
	'haversineMeters is symmetric, zero at self, and finite even for antipodal coordinates',
	{ lat1: Lat, lng1: Lng, lat2: Lat, lng2: Lng },
	({ lat1, lng1, lat2, lng2 }) => {
		const a: Point = { lat: lat1, lng: lng1 };
		const b: Point = { lat: lat2, lng: lng2 };
		const anti: Point = { lat: -lat1, lng: lng1 >= 0 ? lng1 - 180 : lng1 + 180 };
		expect(haversineMeters(a, a)).toBe(0);
		expect(haversineMeters(a, b)).toBe(haversineMeters(b, a));
		const antiDist = haversineMeters(a, anti);
		expect(Number.isFinite(antiDist)).toBe(true);
		expect(antiDist).toBeGreaterThan(20_000_000);
	},
	{ arbitrary: { seed: SEED + 2, runs: RUNS } }
);

it.prop(
	'imageFlags treats portrait and landscape orientations identically and respects GPS tolerance',
	{
		w: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 4000 })),
		h: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 4000 })),
		deltaMeters: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 })),
		editor: Schema.Literals(['', 'Apple iPhone 15', 'Adobe Photoshop 2026', 'Snapseed'])
	},
	({ w, h, deltaMeters, editor }) => {
		const now = Instant.make('2026-09-25T10:00:00.000Z');
		const site: Point = { lat: 1.35, lng: 103.82 };
		const gps: Point = { lat: site.lat + deltaMeters / 111_111, lng: site.lng };
		const makeFacts = (width: number, height: number): ImageFacts => ({
			format: 'jpeg',
			width,
			height,
			sha256: 'a'.repeat(64),
			pdq: '0'.repeat(64),
			exif: {
				taken_at: Instant.make('2026-09-25T09:00:00.000Z'),
				gps,
				...(editor === '' ? {} : { software: editor })
			}
		});
		const landscape = imageFlags(makeFacts(w, h), 'image/jpeg', now, site);
		const portrait = imageFlags(makeFacts(h, w), 'image/jpeg', now, site);
		expect(portrait.sort()).toEqual(landscape.sort());

		const expectLow = Math.max(w, h) < 640 || Math.min(w, h) < 480;
		expect(landscape.includes('low_quality')).toBe(expectLow);

		const actualDist = haversineMeters(gps, site);
		expect(landscape.includes('location_mismatch')).toBe(actualDist > SITE_LOCATION_TOLERANCE_M);

		const expectEdited = /photoshop|snapseed/i.test(editor);
		expect(landscape.includes('edited_metadata')).toBe(expectEdited);
	},
	{ arbitrary: { seed: SEED + 3, runs: RUNS } }
);

it('imageFlags catches MIME mismatches, future EXIF timestamps, and accepts octet-stream', () => {
	const now = Instant.make('2026-09-25T10:00:00.000Z');
	const base: ImageFacts = {
		format: 'jpeg',
		width: 480,
		height: 640,
		sha256: 'a'.repeat(64),
		pdq: '0'.repeat(64),
		exif: {}
	};
	expect(imageFlags(base, 'image/jpeg', now, null)).toEqual(['missing_geolocation']);
	expect(imageFlags(base, 'application/octet-stream', now, null)).toEqual(['missing_geolocation']);
	expect(imageFlags(base, 'image/png', now, null)).toContain('metadata_anomaly');
	expect(
		imageFlags(
			{ ...base, exif: { taken_at: Instant.make('2026-09-27T10:00:00.000Z') } },
			'image/jpeg',
			now,
			null
		)
	).toContain('metadata_anomaly');
	expect(
		photoSourceKey(
			{
				kind: 'message',
				integration: 'whatsapp',
				conversation_id: 'chat-1',
				message_id: 'msg-1',
				attachment_id: 'att-1',
				sender_id: '6591234567@s.whatsapp.net'
			},
			'file-1'
		)
	).toBe('whatsapp:chat-1:msg-1:att-1');
	expect(photoSourceKey({ kind: 'workspace_upload' }, 'file-1')).toBe('workspace:file-1');
});

it.prop(
	'hexToBinaryEmbedding expands every hex digit to 4 binary bits with L2^2 equal to Hamming distance',
	{
		a: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }))).check(
			Schema.isMinLength(16),
			Schema.isMaxLength(16)
		),
		b: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }))).check(
			Schema.isMinLength(16),
			Schema.isMaxLength(16)
		)
	},
	({ a, b }) => {
		const hexA = a.map((n) => n.toString(16)).join('');
		const hexB = b.map((n) => n.toString(16)).join('');
		const vecA = hexToBinaryEmbedding(hexA);
		const vecB = hexToBinaryEmbedding(hexB);
		expect(vecA).toHaveLength(64);
		expect(vecA.every((bit) => bit === 0 || bit === 1)).toBe(true);
		const hamming = vecA.reduce((acc, bit, i) => acc + (bit !== vecB[i] ? 1 : 0), 0);
		expect(Math.round(l2Distance(vecA, vecB) ** 2)).toBe(hamming);
	},
	{ arbitrary: { seed: SEED + 4, runs: RUNS } }
);

const photoId = (n: number): Id<'photo_evidence'> =>
	fixtureId('photo_evidence', `019f6f10-0003-7000-8000-${String(n).padStart(12, '0')}`);

const jobId = (n: number): Id<'job_assignments'> =>
	fixtureId('job_assignments', `019f6f10-0004-7000-8000-${String(n).padStart(12, '0')}`);

const fakeRef = (n: number, name = `IMG_${n}.jpg`): FileRef =>
	file_ref({
		id: fixtureId('sys_file', `019f6f10-0005-7000-8000-${String(n).padStart(12, '0')}`),
		name,
		mime: 'image/jpeg'
	});

it.prop(
	'selectInferencePhotos respects count and byte budgets, excludes failed photos, and is order-invariant',
	{
		specs: Schema.Array(
			Schema.Struct({
				bytes: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 5_000_000 })),
				failed: Schema.Boolean,
				flagged: Schema.Boolean
			})
		).check(Schema.isMaxLength(12))
	},
	({ specs }) => {
		const photos: ReviewPhoto[] = specs.map((spec, i) => {
			const photo = fakeRef(i + 1);
			const base = {
				id: photoId(i + 1),
				photo,
				flags: spec.flagged ? (['location_mismatch'] as const) : [],
				matched_evidence_ids: [],
				created_at: `2026-09-25T10:${String(i).padStart(2, '0')}:00.000Z`
			};
			return spec.failed
				? { ...base, inspection: 'failed', sha256: null }
				: {
						...base,
						inspection: 'inspected',
						visual: photo,
						visualBytes: spec.bytes,
						sha256: `${i}`.padStart(64, '0')
					};
		});
		const forward = selectInferencePhotos(photos);
		const reversed = selectInferencePhotos([...photos].reverse());
		expect(forward.map((p) => p.id)).toEqual(reversed.map((p) => p.id));
		expect(forward.length).toBeLessThanOrEqual(MAX_INFERENCE_IMAGES);
		const totalBytes = forward.reduce((sum, p) => sum + p.visualBytes, 0);
		expect(totalBytes).toBeLessThanOrEqual(MAX_INFERENCE_IMAGE_BYTES);
		expect(forward.every((p) => p.inspection === 'inspected')).toBe(true);
	},
	{ arbitrary: { seed: SEED + 5, runs: RUNS } }
);

it.effect.prop(
	'judge preserves suspicious verdict on message-only jobs and enforces exact photo citation when photos are attached',
	{
		hasPhotos: Schema.Boolean,
		suspicious: Schema.Boolean,
		citesValidPhoto: Schema.Boolean
	},
	({ hasPhotos, suspicious, citesValidPhoto }) =>
		Effect.gen(function* () {
			const photo = fakeRef(1, 'site-front.jpg');
			const rep: InspectedReviewPhoto = {
				id: photoId(1),
				photo,
				visual: photo,
				visualBytes: 50_000,
				sha256: 'a'.repeat(64),
				flags: [],
				matched_evidence_ids: [],
				created_at: '2026-09-25T10:00:00.000Z',
				inspection: 'inspected'
			};
			const representatives = hasPhotos ? [rep] : [];
			const evidenceAssetName =
				hasPhotos && citesValidPhoto ? 'site-front.jpg' : citesValidPhoto ? '' : 'invented.jpg';
			const result = yield* judge(
				representatives,
				{
					suspicious,
					reason: 'Contractor reported work at a different block.',
					evidence_asset_name: evidenceAssetName
				},
				[]
			);
			if (!suspicious) {
				expect(result.suspicious).toBe(false);
				expect(result.evidence_id).toBeNull();
			} else if (!hasPhotos) {
				expect(result.suspicious).toBe(true);
				expect(result.evidence_id).toBeNull();
				expect(result.reason).toContain('Contractor reported work');
			} else if (citesValidPhoto) {
				expect(result.suspicious).toBe(true);
				expect(result.evidence_id).toBe(rep.id);
			} else {
				expect(result.suspicious).toBe(false);
				expect(result.evidence_id).toBeNull();
			}
		}),
	{ arbitrary: { seed: SEED + 6, runs: RUNS } }
);

it.effect('judge refuses empty or whitespace reasons with ReviewDecisionInvalid', () =>
	Effect.gen(function* () {
		const err = yield* Effect.flip(
			judge([], { suspicious: false, reason: '   ', evidence_asset_name: '' }, [])
		);
		expect(err._tag).toBe('ReviewDecisionInvalid');
	})
);

it.prop(
	'nominate respects distinctiveness margin and MAX_CANDIDATES cap',
	{
		d1: Schema.Finite.check(Schema.isBetween({ minimum: 0.01, maximum: 0.3 })),
		gap: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 0.1 }))
	},
	({ d1, gap }) => {
		const probe = photoId(1);
		const c1 = photoId(10);
		const c2 = photoId(11);
		const winners = nominate(
			[probe],
			[
				{ probe, distance: d1, candidate: { id: c1 } },
				{ probe, distance: d1 + gap, candidate: { id: c2 } }
			]
		);
		expect(winners.length).toBeLessThanOrEqual(MAX_CANDIDATES);
		if (gap < SCENE_MIN_DISTINCTIVENESS - 1e-9) expect(winners).toHaveLength(0);
		else if (gap > SCENE_MIN_DISTINCTIVENESS + 1e-9) {
			expect(winners).toHaveLength(1);
			expect(winners[0]?.id).toBe(c1);
		}
	},
	{ arbitrary: { seed: SEED + 7, runs: RUNS } }
);

it.prop(
	'nextRetrySlot is strictly after now and lands on an even UTC hour within 2 hours',
	{
		epochSeconds: Schema.Int.check(
			Schema.isBetween({ minimum: 1_700_000_000, maximum: 1_900_000_000 })
		)
	},
	({ epochSeconds }) => {
		const nowMs = epochSeconds * 1000;
		const now = Instant.unsafe(new Date(nowMs).toISOString());
		const slot = nextRetrySlot(now);
		const slotDate = new Date(slot);
		const diffMs = slotDate.getTime() - nowMs;
		expect(diffMs).toBeGreaterThan(0);
		expect(diffMs).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
		expect(slotDate.getUTCHours() % 2).toBe(0);
		expect(slotDate.getUTCMinutes()).toBe(0);
		expect(slotDate.getUTCSeconds()).toBe(0);
	},
	{ arbitrary: { seed: SEED + 8, runs: RUNS } }
);

it.prop(
	'matchBatchDuplicates is symmetric and order-invariant across permutations',
	{
		jobs: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))).check(
			Schema.isMinLength(2),
			Schema.isMaxLength(6)
		),
		buckets: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))).check(
			Schema.isMinLength(2),
			Schema.isMaxLength(6)
		)
	},
	({ jobs, buckets }) => {
		const count = Math.min(jobs.length, buckets.length);
		const makeVec = (bucket: number) =>
			Array.from({ length: 64 }, (_, i) => (i >= bucket * 20 && i < (bucket + 1) * 20 ? 1 : 0));
		const items: BatchDuplicateItem[] = Array.from({ length: count }, (_, i) => {
			const bucket = buckets[i] ?? 0;
			return {
				id: photoId(i + 1),
				job_assignment_id: jobId(jobs[i] ?? 1),
				sha256: `hash-${bucket}`,
				embedding: makeVec(bucket),
				near: []
			};
		});
		const forward = matchBatchDuplicates(items);
		const reversed = matchBatchDuplicates([...items].reverse());
		for (const item of items) {
			expect(forward.get(item.id)).toEqual(reversed.get(item.id));
		}
		for (const a of items) {
			const resA = forward.get(a.id);
			for (const bId of resA?.matchedEvidenceIds ?? []) {
				const resB = forward.get(bId);
				expect(resB?.matchedEvidenceIds).toContain(a.id);
			}
		}
	},
	{ arbitrary: { seed: SEED + 9, runs: RUNS } }
);

it.prop(
	'planWorkOrderImport conserves total rows and is idempotent on replay',
	{
		rowsSpec: Schema.Array(
			Schema.Struct({
				siteIdx: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
				dayOffset: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
				hasCoords: Schema.Boolean,
				hasRef: Schema.Boolean
			})
		).check(Schema.isMinLength(1), Schema.isMaxLength(10))
	},
	({ rowsSpec }) => {
		const existingSites = [
			{ id: 'site-existing-0', site_code: 'SC-0', site_key: '500000' }
		] as const;
		const rows: WorkOrder[] = rowsSpec.map((spec, idx) => ({
			site:
				spec.siteIdx === 0 ? 'SC-0' : `10 Road ${spec.siteIdx}, Singapore ${500000 + spec.siteIdx}`,
			scheduled_for: `2026-10-0${spec.dayOffset}`,
			title: `Task ${spec.siteIdx}-${spec.dayOffset}`,
			...(spec.hasCoords ? { latitude: 1.3 + spec.siteIdx * 0.01, longitude: 103.8 } : {}),
			...(spec.hasRef ? { external_ref: `REF-${idx}` } : {})
		}));
		const plan1 = planWorkOrderImport(rows, existingSites, []);
		expect(plan1.created + plan1.skipped + plan1.unlocated.length).toBe(rows.length);

		const nextSites = [
			...existingSites,
			...plan1.newSites.map((s, i) => ({
				id: `site-new-${i}`,
				site_code: null,
				site_key: s.site_key
			}))
		];
		const nextJobs = [
			...plan1.onSites.map((j) => ({
				site_id: j.site_id,
				scheduled_for: j.scheduled_for,
				title: j.title,
				external_ref: j.external_ref ?? null
			})),
			...plan1.newSites.flatMap((s, i) =>
				s.job_assignments.map((j) => ({
					site_id: `site-new-${i}`,
					scheduled_for: j.scheduled_for,
					title: j.title,
					external_ref: j.external_ref ?? null
				}))
			)
		];
		const plan2 = planWorkOrderImport(rows, nextSites, nextJobs);
		expect(plan2.created).toBe(0);
		expect(plan2.sites).toBe(0);
		expect(plan2.skipped).toBe(plan1.created + plan1.skipped);
		expect(plan2.unlocated).toEqual(plan1.unlocated);
	},
	{ arbitrary: { seed: SEED + 10, runs: RUNS } }
);

it.prop(
	'memberByContact equates +65 and local SG numbers and returns null on ambiguity',
	{
		digits: Schema.Int.check(Schema.isBetween({ minimum: 80000000, maximum: 99999999 })),
		duplicate: Schema.Boolean
	},
	({ digits, duplicate }) => {
		const local = String(digits);
		const members = [
			{ id: 'm1', email: 'a@field.test', phone: `+65${local}` },
			...(duplicate ? [{ id: 'm2', email: 'b@field.test', phone: local }] : [])
		];
		const expected = duplicate ? null : 'm1';
		expect(memberByContact(members, local)).toBe(expected);
		expect(memberByContact(members, `+65 ${local.slice(0, 4)} ${local.slice(4)}`)).toBe(expected);
		expect(memberByContact(members, `65${local}`)).toBe(expected);
		const [primary] = members;
		expect(senderName(`65${local}@s.whatsapp.net`, [{ ...present(primary), name: 'Ali' }])).toBe(
			'Ali'
		);
	},
	{ arbitrary: { seed: SEED + 11, runs: RUNS } }
);

it.prop(
	'handover CSV always writes explicit headers and disambiguates identical site names',
	{
		rawValue: Schema.String.check(Schema.isMaxLength(40))
	},
	({ rawValue }) => {
		const emptyJobsCsv = csv(JOB_CSV_COLUMNS, []);
		expect(emptyJobsCsv).toBe(JOB_CSV_COLUMNS.join(','));
		const emptyPhotosCsv = csv(PHOTO_CSV_COLUMNS, []);
		expect(emptyPhotosCsv).toBe(PHOTO_CSV_COLUMNS.join(','));

		const encoded = csv(['a', 'b'] as const, [{ a: rawValue, b: 'plain' }]);
		expect(encoded.startsWith('a,b\r\n')).toBe(true);
		if (/[",\r\n]/.test(rawValue)) {
			expect(encoded).toContain(`"${rawValue.replaceAll('"', '""')}"`);
		}

		const s1 = {
			id: fixtureId('sites', '019f6f10-0001-7000-8000-000000000001'),
			site_code: null,
			name: 'Blk 133 Bedok North',
			site_key: '460133#05-12',
			location: { lat: 1.32, lng: 103.93 },
			address: 'Blk 133 Bedok North',
			unit_number: '#05-12',
			client_name: null,
			house_type: null,
			floor_area_sqm: null
		};
		const s2 = {
			...s1,
			id: fixtureId('sites', '019f6f10-0001-7000-8000-000000000002'),
			site_key: '460133#05-13',
			unit_number: '#05-13'
		};
		const files = buildHandoverFiles([s1, s2], [], []);
		expect(files).toHaveLength(6);
		expect(new Set(files.map((f) => f.name)).size).toBe(6);
		const photoCsvs = files.filter((f) => f.name.endsWith('_photo_evidence.csv'));
		expect(photoCsvs.every((f) => f.content === PHOTO_CSV_COLUMNS.join(','))).toBe(true);
	},
	{ arbitrary: { seed: SEED + 12, runs: RUNS } }
);
