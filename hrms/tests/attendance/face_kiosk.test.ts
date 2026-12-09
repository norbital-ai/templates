import assert from 'node:assert/strict';
import { describe, expect, it } from '@effect/vitest';
import { Instant, type Id } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.js';
import { ENTITY, pack, packTerms, query, refusal, storedQuery, uuid, workspace } from '../kit.js';
import {
	ARCFACE_DST_112,
	applySimilarityTransform,
	assessFaceQuality,
	estimateSimilarityTransform,
	normalizePhotometric112,
	warpFace112,
	type FivePoints,
	type Point3D
} from '../../src/app/attendance/align.js';
import { ARCFACE_EMBEDDING_DIM, ARCFACE_MODEL_ID } from '../../src/app/attendance/config.js';
import {
	buildFaceTemplateBank,
	cosineSimilarity,
	l2Normalize,
	matchFaceGallery,
	prepareGallery
} from '../../src/app/attendance/embed.js';
import {
	fusedKioskProbe,
	observeKioskHold,
	settleKioskHold,
	type KioskHold
} from '../../src/app/attendance/hold.js';
import {
	personStintsRead,
	planPunch,
	stationCatalogueRead,
	stintsDayRead,
	type Station,
	type StationEmployment
} from '../../src/app/attendance/punch.js';
import {
	resolveKioskSchedule,
	type KioskShiftDefinition,
	type KioskShiftPattern
} from '../../src/app/attendance/schedule.js';
import { buildKioskUrl, parseKioskUrlParams } from '../../src/app/attendance/settings.js';

const unitVec = (seed: number, noise = 0): number[] => {
	const raw = Array.from({ length: ARCFACE_EMBEDDING_DIM }, (_, i) => {
		const base = Math.sin((i + 1) * (seed * 0.73 + 0.19)) + Math.cos((i + 3) * (seed * 0.37));
		const pert = noise === 0 ? 0 : noise * Math.sin((i + 7) * 1.91 + seed);
		return base + pert;
	});
	return l2Normalize(raw);
};

const syntheticMesh = (overrides?: Partial<{ ear: number; depth: number }>): Point3D[] => {
	const ear = overrides?.ear ?? 0.28;
	const depth = overrides?.depth ?? 25;
	const mesh: Point3D[] = Array.from({ length: 468 }, () => [320, 240, 0] as const);
	// Left eye (33 outer, 133 inner, 159 top, 145 bottom)
	mesh[33] = [260, 210, 0];
	mesh[133] = [300, 210, 0];
	mesh[159] = [280, 210 - (40 * ear) / 2, 0];
	mesh[145] = [280, 210 + (40 * ear) / 2, 0];
	// Right eye (362 inner, 263 outer, 386 top, 374 bottom)
	mesh[362] = [340, 210, 0];
	mesh[263] = [380, 210, 0];
	mesh[386] = [360, 210 - (40 * ear) / 2, 0];
	mesh[374] = [360, 210 + (40 * ear) / 2, 0];
	// Nose tip (1) and cheeks (234, 454)
	mesh[1] = [320, 250, -depth];
	mesh[234] = [230, 245, 0];
	mesh[454] = [410, 245, 0];
	// Mouth corners
	mesh[61] = [288, 292, 0];
	mesh[291] = [352, 292, 0];
	return mesh;
};

const syntheticFaceCrop112 = (options?: {
	baseLuma?: number;
	contrast?: number;
	tintR?: number;
	tintB?: number;
	leftBoost?: number;
	specularBlob?: boolean;
}): Uint8ClampedArray => {
	const size = 112;
	const rgba = new Uint8ClampedArray(size * size * 4);
	const base = options?.baseLuma ?? 130;
	const contrast = options?.contrast ?? 35;
	const tintR = options?.tintR ?? 1;
	const tintB = options?.tintB ?? 1;
	const leftBoost = options?.leftBoost ?? 0;
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const checker = ((Math.floor(x / 3) + Math.floor(y / 3)) % 2 === 0 ? 1 : -1) * contrast;
			const l = base + checker + (x < 56 ? leftBoost : 0);
			const isSpec = options?.specularBlob === true && x >= 44 && x <= 68 && y >= 22 && y <= 38;
			const r = isSpec ? 252 : Math.max(0, Math.min(255, Math.round(l * tintR)));
			const g = isSpec ? 250 : Math.max(0, Math.min(255, Math.round(l)));
			const b = isSpec ? 248 : Math.max(0, Math.min(255, Math.round(l * tintB)));
			const i = (y * size + x) * 4;
			rgba[i] = r;
			rgba[i + 1] = g;
			rgba[i + 2] = b;
			rgba[i + 3] = 255;
		}
	}
	return rgba;
};

describe('canonical 5-point alignment, photometric normalization, and quality gates', () => {
	it('recovers rotated, scaled, and translated 5-point landmarks to sub-pixel precision', () => {
		const theta = (18 * Math.PI) / 180;
		const scale = 2.4;
		const cos = Math.cos(theta) * scale;
		const sin = Math.sin(theta) * scale;
		const mapPt = ([x, y]: readonly [number, number]) =>
			[cos * x - sin * y + 180, sin * x + cos * y + 95] as const;
		const src: FivePoints = [
			mapPt(ARCFACE_DST_112[0]),
			mapPt(ARCFACE_DST_112[1]),
			mapPt(ARCFACE_DST_112[2]),
			mapPt(ARCFACE_DST_112[3]),
			mapPt(ARCFACE_DST_112[4])
		];

		const t = estimateSimilarityTransform(src, ARCFACE_DST_112);
		assert.ok(t !== null);
		for (let i = 0; i < 5; i += 1) {
			const s = src[i];
			const target = ARCFACE_DST_112[i];
			if (s === undefined || target === undefined) continue;
			const mapped = applySimilarityTransform(t, s);
			expect(Math.hypot(mapped[0] - target[0], mapped[1] - target[1])).toBeLessThan(1e-4);
		}

		// Warping a 640x480 buffer produces a valid 112x112 RGBA output
		const buf = new Uint8ClampedArray(640 * 480 * 4).fill(140);
		const warped = warpFace112(buf, 640, 480, t);
		expect(warped.length).toBe(112 * 112 * 4);
		expect(warped[3]).toBe(255);
	});

	it('normalizes warm vs cool camera tints and compresses specular sweat highlights', () => {
		const warmLaptop = syntheticFaceCrop112({ tintR: 1.24, tintB: 0.78, specularBlob: true });
		const coolMobile = syntheticFaceCrop112({ tintR: 0.82, tintB: 1.22 });

		const normWarm = normalizePhotometric112(warmLaptop);
		const normCool = normalizePhotometric112(coolMobile);

		const meanChannel = (buf: Uint8ClampedArray, offset: number) => {
			let sum = 0;
			for (let i = offset; i < buf.length; i += 4) sum += buf[i] ?? 0;
			return sum / (buf.length / 4);
		};
		const rawDiffR = Math.abs(meanChannel(warmLaptop, 0) - meanChannel(coolMobile, 0));
		const normDiffR = Math.abs(meanChannel(normWarm, 0) - meanChannel(normCool, 0));
		expect(normDiffR).toBeLessThan(rawDiffR * 0.45);
	});

	it('strictly gates blurry, dark, backlit, multi-face, occluded, and flat-surface frames', () => {
		const mesh = syntheticMesh();
		const fivePoints: FivePoints = [
			[280, 210],
			[360, 210],
			[320, 250],
			[288, 292],
			[352, 292]
		];
		const baseInput = {
			faceCount: 1,
			score: 0.96,
			box: [220, 140, 200, 220] as const,
			imageWidth: 640,
			imageHeight: 480,
			fivePoints,
			mesh,
			rollDeg: 2,
			rawRgba112: syntheticFaceCrop112()
		};

		const good = assessFaceQuality(baseInput);
		expect(good.ok).toBe(true);

		expect(assessFaceQuality({ ...baseInput, faceCount: 2 })).toMatchObject({
			ok: false,
			reason: 'multiple_faces'
		});
		expect(
			assessFaceQuality({ ...baseInput, rawRgba112: syntheticFaceCrop112({ contrast: 1 }) })
		).toMatchObject({ ok: false, reason: 'blurry' });
		expect(
			assessFaceQuality({
				...baseInput,
				rawRgba112: syntheticFaceCrop112({ baseLuma: 20, contrast: 15 })
			})
		).toMatchObject({ ok: false, reason: 'too_dark' });
		expect(
			assessFaceQuality({
				...baseInput,
				rawRgba112: syntheticFaceCrop112({ baseLuma: 100, contrast: 20, leftBoost: 75 })
			})
		).toMatchObject({ ok: false, reason: 'uneven_lighting' });
		expect(assessFaceQuality({ ...baseInput, mesh: syntheticMesh({ ear: 0.05 }) })).toMatchObject({
			ok: false,
			reason: 'eyes_occluded'
		});
		expect(assessFaceQuality({ ...baseInput, mesh: syntheticMesh({ depth: 2 }) })).toMatchObject({
			ok: false,
			reason: 'flat_surface'
		});
	});
});

describe('multi-template ArcFace gallery matching and kiosk hold', () => {
	it('matches genuine cross-device / glasses-off probes and rejects strangers and look-alikes', () => {
		const aliceFrontal = unitVec(10);
		const altNoise = unitVec(11);
		const aliceGlassesOff = l2Normalize(
			aliceFrontal.map((v, i) => v * 0.85 + (altNoise[i] ?? 0) * 0.52)
		);
		const bobFrontal = unitVec(42);
		const stranger = unitVec(77);

		const aliceBuilt = buildFaceTemplateBank({
			frontalShots: [{ embedding: aliceFrontal, quality: 0.92 }],
			sweepShots: [
				{ tag: 'ring_1', embedding: unitVec(10, 0.08), quality: 0.88 },
				{ tag: 'ring_2', embedding: aliceGlassesOff, quality: 0.9 }
			],
			model: ARCFACE_MODEL_ID
		});
		const bobBuilt = buildFaceTemplateBank({
			frontalShots: [{ embedding: bobFrontal, quality: 0.9 }],
			sweepShots: [],
			model: ARCFACE_MODEL_ID
		});

		const gallery = prepareGallery([
			{
				id: 'alice',
				name: 'Alice',
				face_embedding: aliceBuilt.primary,
				face_templates: aliceBuilt.bank
			},
			{ id: 'bob', name: 'Bob', face_embedding: bobBuilt.primary, face_templates: bobBuilt.bank }
		]);

		// Genuine probe with glasses off matches Alice cleanly
		const hit = matchFaceGallery(aliceGlassesOff, gallery);
		expect(hit._tag).toBe('match');
		if (hit._tag === 'match') {
			expect(hit.id).toBe('alice');
			expect(hit.score).toBeGreaterThan(0.7);
		}

		// Stranger is rejected
		const miss = matchFaceGallery(stranger, gallery);
		expect(miss._tag).toBe('unknown');

		// Ambiguous look-alike (equidistant between Alice and clone) fails impostor margin
		const twinGallery = prepareGallery([
			{ id: 'alice', name: 'Alice', face_embedding: aliceFrontal, face_templates: null },
			{
				id: 'twin',
				name: 'Alice Twin',
				face_embedding: l2Normalize(
					aliceFrontal.map((v, i) => v * 0.98 + (bobFrontal[i] ?? 0) * 0.1)
				),
				face_templates: null
			}
		]);
		const ambig = matchFaceGallery(aliceFrontal, twinGallery);
		expect(ambig._tag).toBe('ambiguous');
	});

	it('requires micro-motion on borderline PAD scores and fuses multi-frame probes', () => {
		const vec = unitVec(5);
		const gallery = prepareGallery([
			{ id: 'eve', name: 'Eve', face_embedding: vec, face_templates: null }
		]);
		let hold = observeKioskHold(
			null,
			{ embedding: vec, quality: 0.9, liveScore: 0.72, yawDeg: 0, pitchDeg: 0 },
			1000
		);
		assert.ok(hold !== null);
		expect(hold.needsMicroMotion).toBe(true);

		// Stationary borderline frames stay gated until subtle head motion occurs, however clear the match
		for (let i = 1; i <= 4; i += 1) {
			hold = observeKioskHold(
				hold,
				{ embedding: vec, quality: 0.9, liveScore: 0.72, yawDeg: 0.2, pitchDeg: 0.1 },
				1000 + i * 100
			);
			assert.ok(hold !== null);
			expect(settleKioskHold(hold, gallery)._tag).toBe('continue');
		}

		// Subtle 4-degree turn unlocks borderline PAD; the fused probe of the held frames decides
		hold = observeKioskHold(
			hold,
			{ embedding: vec, quality: 0.95, liveScore: 0.74, yawDeg: 4.0, pitchDeg: 0.2 },
			1600
		);
		assert.ok(hold !== null);
		const verdict = settleKioskHold(hold, gallery);
		expect(verdict).toMatchObject({ _tag: 'settled', result: { _tag: 'match', id: 'eve' } });
		expect(cosineSimilarity(fusedKioskProbe(hold), vec)).toBeGreaterThan(0.99);
	});

	it('settles on the first live frame of a clear match, and waits for the fused probe otherwise', () => {
		const alice = unitVec(21);
		const bob = unitVec(64);
		const gallery = prepareGallery([
			{ id: 'alice', name: 'Alice', face_embedding: alice, face_templates: null },
			{ id: 'bob', name: 'Bob', face_embedding: bob, face_templates: null }
		]);
		const frame = (embedding: readonly number[], liveScore: number) => ({
			embedding,
			quality: 0.9,
			liveScore,
			yawDeg: 0,
			pitchDeg: 0
		});
		const holdOf = (embedding: readonly number[], liveScore: number, frames: number) => {
			let hold: KioskHold | null = null;
			// the head moves a little between frames, as a live person's does
			for (let i = 0; i < frames; i += 1)
				hold = observeKioskHold(
					hold,
					{ ...frame(embedding, liveScore), yawDeg: i * 2 },
					1000 + i * 100
				);
			assert.ok(hold !== null);
			return hold;
		};

		// a clear, fully live match settles on its first frame: no second frame, no read
		expect(settleKioskHold(holdOf(alice, 0.95, 1), gallery)).toMatchObject({
			_tag: 'settled',
			result: { _tag: 'match', id: 'alice' }
		});

		// a match above the floor but short of confident waits for the fused probe of four frames
		const near = l2Normalize(alice.map((v, i) => v * 0.55 + (unitVec(90)[i] ?? 0) * 0.83));
		const nearScore = cosineSimilarity(near, alice);
		expect(nearScore).toBeGreaterThan(0.48);
		expect(nearScore).toBeLessThan(0.6);
		expect(settleKioskHold(holdOf(near, 0.95, 1), gallery)._tag).toBe('continue');
		expect(settleKioskHold(holdOf(near, 0.95, 3), gallery)._tag).toBe('continue');
		expect(settleKioskHold(holdOf(near, 0.95, 4), gallery)).toMatchObject({
			_tag: 'settled',
			result: { _tag: 'match', id: 'alice' }
		});

		// live only above the borderline floor: even a clear match waits for the fused probe
		const borderline = holdOf(alice, 0.7, 3);
		expect(borderline.needsMicroMotion).toBe(false);
		expect(settleKioskHold(borderline, gallery)._tag).toBe('continue');
		expect(settleKioskHold(holdOf(alice, 0.7, 4), gallery)._tag).toBe('settled');

		// a stranger never settles early; four frames end it as unknown
		const stranger = unitVec(77);
		expect(settleKioskHold(holdOf(stranger, 0.95, 1), gallery)._tag).toBe('continue');
		expect(settleKioskHold(holdOf(stranger, 0.95, 4), gallery)).toMatchObject({
			_tag: 'settled',
			result: { _tag: 'unknown' }
		});
	});
});

describe('kiosk persistent URL params and schedule matching', () => {
	it('persists entity, voice, and manual options in URL while preserving unrelated params', () => {
		const url = buildKioskUrl('https://app.norbital.test/attendance/clock?kiosk=attendance', {
			entityId: 'ent_123',
			voiceEnabled: true,
			manualEnabled: false
		});
		expect(url).toBe('/attendance/clock?kiosk=attendance&entity=ent_123&voice=1&manual=0');
		const parsed = parseKioskUrlParams(url.slice(url.indexOf('?')));
		expect(parsed).toEqual({
			entityId: 'ent_123',
			voiceEnabled: true,
			manualEnabled: false
		});
	});

	const dayShift: KioskShiftDefinition = {
		id: 'shift_day',
		code: 'DAY',
		name: 'Morning Shift',
		variant: { day_type: 'WORK', start_time: '09:00', end_time: '18:00', ends_next_day: false }
	};
	const restShift: KioskShiftDefinition = {
		id: 'shift_rest',
		code: 'REST',
		name: 'Rest Day',
		variant: { day_type: 'REST' }
	};
	const nightShift: KioskShiftDefinition = {
		id: 'shift_night',
		code: 'NIGHT',
		name: 'Night Shift',
		variant: { day_type: 'WORK', start_time: '22:00', end_time: '06:00', ends_next_day: true }
	};
	const shiftsById = new Map([
		[dayShift.id, dayShift],
		[restShift.id, restShift],
		[nightShift.id, nightShift]
	]);
	const weeklyPattern: KioskShiftPattern = {
		id: 'pat_week',
		code: 'MON_FRI',
		pattern: {
			days: {
				MONDAY: dayShift.id,
				TUESDAY: dayShift.id,
				WEDNESDAY: dayShift.id,
				THURSDAY: dayShift.id,
				FRIDAY: dayShift.id,
				SATURDAY: restShift.id,
				SUNDAY: restShift.id
			}
		}
	};
	const patternsById = new Map([[weeklyPattern.id, weeklyPattern]]);

	it('matches explicit roster WORK, blocks REST/OFF, and allows planned overtime on rest day', () => {
		const resWork = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: {
				id: 'r1',
				revision: 1,
				work_date: '2026-12-08',
				shift_definition_id: dayShift.id
			},
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(resWork).toMatchObject({
			_tag: 'scheduled',
			source: 'roster',
			shiftLabel: 'Morning Shift (09:00–18:00)'
		});

		const resRest = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: {
				id: 'r1',
				revision: 1,
				work_date: '2026-12-08',
				shift_definition_id: restShift.id
			},
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(resRest).toMatchObject({ _tag: 'not_scheduled', reason: 'rest_or_off_day' });

		const resOt = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: {
				id: 'r1',
				revision: 1,
				work_date: '2026-12-08',
				shift_definition_id: restShift.id,
				planned_overtime_intervals: [{ start: '2026-12-08T01:00:00Z', end: '2026-12-08T05:00:00Z' }]
			},
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(resOt).toMatchObject({ _tag: 'scheduled', source: 'roster' });
	});

	it('matches shift pattern on workdays, blocks weekends/holidays/leave/unscheduled, and closes overnight shifts', () => {
		// Tuesday 2026-12-08 matches weekly pattern
		const patWork = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: weeklyPattern.id }],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(patWork).toMatchObject({ _tag: 'scheduled', source: 'shift_pattern' });

		// Sunday 2026-12-06 is REST under weekly pattern
		const patSun = resolveKioskSchedule({
			workDate: '2026-12-06',
			nowMs: Date.parse('2026-12-06T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: weeklyPattern.id }],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(patSun).toMatchObject({ _tag: 'not_scheduled', reason: 'rest_or_off_day' });

		// Published public holiday blocks un-rostered pattern work
		const patHol = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: weeklyPattern.id }],
			patternsById,
			shiftsById,
			holidays: [
				{
					date: '2026-12-08',
					name: 'National Day',
					kind: 'PUBLIC_HOLIDAY',
					published_at: '2026-01-01T00:00:00Z'
				}
			],
			leaves: []
		});
		expect(patHol).toMatchObject({
			_tag: 'not_scheduled',
			reason: 'public_holiday',
			detail: 'National Day'
		});

		// Full-day approved leave blocks punch
		const patLeave = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: weeklyPattern.id }],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: [
				{
					encashment: false,
					leave_catalog_entry_day: [
						{ incurred_on: '2026-12-08', part: 'AM' },
						{ incurred_on: '2026-12-08', part: 'PM' }
					]
				}
			]
		});
		expect(patLeave).toMatchObject({ _tag: 'not_scheduled', reason: 'on_leave' });

		// No roster & no pattern -> not scheduled
		const unscheduled = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T01:00:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(unscheduled).toMatchObject({ _tag: 'not_scheduled', reason: 'no_schedule' });

		// Overnight shift open interval from yesterday closes as Clock Out
		const overnight = resolveKioskSchedule({
			workDate: '2026-12-08',
			nowMs: Date.parse('2026-12-08T06:05:00Z'),
			employeeId: 'emp_1',
			todayRoster: null,
			yesterdayRoster: {
				id: 'r_prev',
				revision: 2,
				work_date: '2026-12-07',
				shift_definition_id: nightShift.id,
				actual_worked_intervals: [{ start: '2026-12-07T22:00:00Z', end: null }]
			},
			replacedRoster: [],
			contractTerms: [],
			patternsById,
			shiftsById,
			holidays: [],
			leaves: []
		});
		expect(overnight).toMatchObject({ _tag: 'close_overnight', rosterRow: { id: 'r_prev' } });
	});
});

describe('kiosk punch planned from the loaded station day', () => {
	const employment: StationEmployment = {
		id: idOf('employment', uuid(41)),
		employee_id: idOf('employee_profile', uuid(42)),
		employee_number: 'E-41',
		effective_range: { from: '2026-01-01', to: null }
	};
	const day = {
		id: idOf('shift_definition', uuid(43)),
		code: 'DAY',
		name: 'Morning Shift',
		variant: {
			day_type: 'WORK' as const,
			start_time: '09:00',
			end_time: '18:00',
			ends_next_day: false
		}
	};
	const rest = {
		id: idOf('shift_definition', uuid(44)),
		code: 'REST',
		name: 'Rest Day',
		variant: { day_type: 'REST' as const }
	};
	const week: KioskShiftPattern = {
		id: 'pat_station',
		code: 'MON_FRI',
		pattern: {
			days: {
				MONDAY: day.id,
				TUESDAY: day.id,
				WEDNESDAY: day.id,
				THURSDAY: day.id,
				FRIDAY: day.id,
				SATURDAY: rest.id,
				SUNDAY: rest.id
			}
		}
	};
	const station = (roster: Station['roster'] = []): Station => ({
		timeZone: 'Asia/Kuala_Lumpur',
		employments: [employment],
		terms: [
			{ employment_id: employment.id, effective_from: '2026-01-01', shift_pattern_id: week.id }
		],
		patterns: new Map([[week.id, week]]),
		shifts: new Map<string, KioskShiftDefinition & { readonly id: Id<'shift_definition'> }>([
			[day.id, day],
			[rest.id, rest]
		]),
		roster,
		holidays: [],
		leaves: []
	});
	// Tuesday 2026-12-08, 09:00 in Kuala Lumpur
	const arrival = Date.parse('2026-12-08T01:00:00Z');

	it('arrives with one create, holds a repeat inside the cooldown, and leaves with one update', () => {
		const first = planPunch(station(), employment, 'FACE', arrival);
		assert.ok(first._tag === 'create');
		expect(first.punch).toMatchObject({ status: 'in', source: 'shift_pattern' });
		expect(String(first.input.work_date)).toBe('2026-12-08');
		expect(first.input.shift_definition_id).toBe(day.id);

		const written: Station['roster'] = [
			{
				id: idOf('roster_entry', uuid(45)),
				revision: 1,
				employment_id: employment.id,
				work_date: '2026-12-08',
				shift_definition_id: day.id,
				planned_overtime_intervals: null,
				actual_worked_intervals: [{ start: Instant.fromEpochMillis(arrival), end: null }]
			}
		];
		expect(planPunch(station(written), employment, 'FACE', arrival + 30_000)).toMatchObject({
			_tag: 'blocked',
			punch: { reason: 'cooldown', retryAfterMs: 30_000 }
		});

		const leaving = planPunch(station(written), employment, 'FACE', arrival + 8 * 3_600_000);
		assert.ok(leaving._tag === 'update');
		expect(leaving.punch).toMatchObject({ status: 'out', source: 'roster' });
		expect(leaving.input.target).toEqual({ id: written[0]?.id, revision: 1 });
		expect(leaving.input.set.actual_worked_intervals?.[0]?.end).toBe(
			Instant.fromEpochMillis(arrival + 8 * 3_600_000)
		);
	});

	it('writes nothing on a rest day', () => {
		expect(
			planPunch(station(), employment, 'MANUAL', Date.parse('2026-12-06T01:00:00Z'))
		).toMatchObject({
			_tag: 'blocked',
			punch: { reason: 'notScheduled', scheduleReason: 'rest_or_off_day' }
		});
	});
});

describe('live workspace policies for self-help enrollment and kiosk schedule reads', () => {
	const NOW = '2026-12-08T02:00:00.000Z';
	const PROFILE = idOf('employee_profile', uuid(4));
	const USER = idOf('sys_user', uuid(3));
	const seed = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(8000), {}, [], []);

	it.live(
		'allows employee self-help 512-d face enrollment without consent and grants kiosk entity + schedule reads',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const self = yield* t.as(t.member(['employee'], { id: USER }));
				const target = (yield* storedQuery(t, {
					employee_profile: { where: { id: { eq: PROFILE } }, limit: 1 }
				})).employee_profile.rows[0];
				assert.ok(target !== undefined);

				const emb = unitVec(12);
				const enrolled = yield* self.act({
					'employee_profile.update': [
						{
							target,
							set: {
								face_embedding: emb,
								face_templates: {
									model: ARCFACE_MODEL_ID,
									vectors: [{ tag: 'frontal', embedding: emb, quality: 0.94 }]
								},
								face_enrolled_at: Instant.unsafe(NOW),
								face_enrollment_status: 'APPROVED'
							}
						}
					]
				});
				expect(enrolled.kind).toBe('committed');

				// Employee cannot self-suspend or bypass a HR suspension
				const current = (yield* storedQuery(t, {
					employee_profile: { where: { id: { eq: PROFILE } }, limit: 1 }
				})).employee_profile.rows[0];
				assert.ok(current !== undefined);
				const suspendRefusal = yield* refusal(
					self.act({
						'employee_profile.update': [
							{ target: current, set: { face_enrollment_status: 'SUSPENDED' } }
						]
					})
				);
				expect(suspendRefusal.key).toBe('errors.kiosk_face_enrollment_undo');

				// Kiosk can list non-confidential entities sorted by name and read schedule models + face_templates
				const kiosk = yield* t.as(t.member(['kiosk']));
				const got = yield* query(t, kiosk, {
					entity: { output: 'kiosk', fields: ['name'], order_by: { name: 'asc' }, limit: 20 },
					employee_profile: {
						output: 'kiosk',
						where: { face_enrollment_status: { eq: 'APPROVED' } },
						fields: ['name', 'face_embedding', 'face_templates'],
						limit: 20
					},
					contract_terms: {
						output: 'kiosk',
						fields: ['effective_from', 'shift_pattern_id'],
						limit: 20
					},
					shift_pattern: { output: 'kiosk', fields: ['code', 'pattern'], limit: 20 },
					shift_definition: { output: 'kiosk', fields: ['code', 'variant'], limit: 20 },
					holiday: { output: 'kiosk', fields: ['date', 'name', 'kind'], limit: 20 },
					leave_catalog_entry: { output: 'kiosk', fields: ['encashment'], limit: 20 }
				});
				expect(got.entity.rows.length).toBeGreaterThanOrEqual(1);
				expect(got.employee_profile.rows.length).toBe(1);
				expect(got.employee_profile.rows[0]?.face_embedding?.length).toBe(512);
				expect(got.employee_profile.rows[0]?.face_templates).toMatchObject({
					model: ARCFACE_MODEL_ID
				});

				// the kiosk's own reads, as the clock page makes them: its catalogue at boot, a person's day once identified
				const station = yield* query(t, kiosk, stationCatalogueRead(ENTITY));
				expect(station.entity.rows.length).toBe(1);
				const stints = yield* query(t, kiosk, personStintsRead(ENTITY, PROFILE));
				expect(stints.employment.rows.length).toBe(1);
				const day = yield* query(
					t,
					kiosk,
					stintsDayRead(
						ENTITY,
						stints.employment.rows.map((row) => row.id),
						'2026-12-08'
					)
				);
				expect(day.contract_terms.rows.length).toBe(1);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
