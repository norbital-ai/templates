// Face enrollment: the ring fills one sector at a time and only the next one, the flow only moves forward, and the
// enrolled photo becomes the profile's avatar. Embeddings and image bytes are synthetic; no real face is involved.
import assert from 'node:assert/strict';
import { describe, expect, it } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { ARCFACE_EMBEDDING_DIM } from '../../src/app/attendance/config.js';
import { l2Normalize } from '../../src/app/attendance/embed.js';
import {
	advanceEnrollment,
	enrollmentChange,
	FRONTAL_SHOTS,
	initialCapture,
	initialEnrollment,
	observeFrame,
	photoCrop,
	RING_SECTORS,
	ringProgress,
	SECTOR_DEG,
	type Capture,
	type Captured,
	type Complete,
	type Enrollment,
	type EnrollmentEvent,
	type FrameObservation
} from '../../src/lib/ui/person/guided_capture.js';
import { profilePhoto } from '../../src/data/model/employee_profile/profile_photo.js';
import { idOf } from '../../src/lib/reads.js';
import { pack, packTerms, storedQuery, uuid, workspace } from '../kit.js';

const unitVec = (seed: number, noise = 0): number[] =>
	l2Normalize(
		Array.from(
			{ length: ARCFACE_EMBEDDING_DIM },
			(_, i) =>
				Math.sin((i + 1) * (seed * 0.73 + 0.19)) +
				Math.cos((i + 3) * (seed * 0.37)) +
				noise * Math.sin((i + 7) * 1.91 + seed)
		)
	);

const RAD = Math.PI / 180;
/** A live, sharp frame of the enrolled person with the head turned `radiusDeg` toward `angleDeg` on the ring. */
const toward = (
	angleDeg: number,
	radiusDeg = 20,
	liveScore = 0.95
): Extract<FrameObservation, { ok: true }> => ({
	ok: true,
	// the person frame: +yaw to the person's right (the ring's right on the mirrored preview), Human's pitch grows down
	yawRad: Math.sin(angleDeg * RAD) * radiusDeg * RAD,
	pitchRad: -Math.cos(angleDeg * RAD) * radiusDeg * RAD,
	qualityScore: 0.9,
	liveScore,
	embedding: unitVec(1, 0.04)
});
const straight = { ...toward(0, 0), qualityScore: 0.92 };

/** Frames a second apart: slow enough for the speed gate, spaced enough for the shot interval. */
const run = (start: Capture, frames: readonly FrameObservation[], from: number) => {
	let capture = start;
	const captured: (Captured | null)[] = [];
	frames.forEach((obs, i) => {
		const step = observeFrame(capture, obs, from + i * 1000);
		capture = step.capture;
		captured.push(step.captured);
	});
	return { capture, captured };
};

const framed = () => run(initialCapture(), Array(FRONTAL_SHOTS).fill(straight), 1000).capture;

const complete = (): Complete => {
	const done = run(
		framed(),
		Array.from({ length: RING_SECTORS }, (_, i) => toward(i * SECTOR_DEG)),
		10_000
	).capture;
	assert.ok(done._tag === 'complete');
	return done;
};

describe('the enrollment ring', () => {
	it('lights nothing until the turn begins, then fills strictly in order and never goes back', () => {
		const start = initialCapture();
		expect(ringProgress(start)).toEqual({ filled: 0, total: RING_SECTORS });

		// the frontal anchor locks without lighting the ring
		const partial = run(start, [straight, straight], 1000);
		expect(partial.capture._tag).toBe('framing');
		expect(ringProgress(partial.capture).filled).toBe(0);
		let capture = framed();
		expect(capture._tag).toBe('turning');
		expect(ringProgress(capture).filled).toBe(0);

		// a later sector does not fill out of turn
		let step = observeFrame(capture, toward(2 * SECTOR_DEG), 5000);
		expect(step.captured).toBeNull();
		expect(step.capture).toMatchObject({ hint: 'follow_marker' });
		expect(ringProgress(step.capture).filled).toBe(0);

		// the next sector fills, from a rough direction well off its centre
		step = observeFrame(step.capture, toward(-25), 6000);
		expect(step.captured).toEqual({ kind: 'sector', index: 0 });
		capture = step.capture;
		expect(ringProgress(capture).filled).toBe(1);

		// turning back to a filled sector neither refills it nor empties the ring
		step = observeFrame(capture, toward(0), 7000);
		expect(step.captured).toBeNull();
		expect(ringProgress(step.capture).filled).toBe(1);

		// a turned frame only borderline live still counts: the turn is the motion a photo cannot make
		step = observeFrame(step.capture, toward(SECTOR_DEG + 30, 20, 0.7), 8000);
		expect(step.captured).toEqual({ kind: 'sector', index: 1 });

		// the rest in order completes it
		const rest = run(
			step.capture,
			Array.from({ length: RING_SECTORS - 2 }, (_, i) => toward((i + 2) * SECTOR_DEG)),
			9000
		);
		expect(rest.captured.map((c) => (c?.kind === 'sector' ? c.index : null))).toEqual([
			2, 3, 4, 5, 6, 7
		]);
		expect(rest.capture._tag).toBe('complete');
		expect(ringProgress(rest.capture)).toEqual({ filled: RING_SECTORS, total: RING_SECTORS });
	});

	it('captures nothing on a failed gate and names what to fix', () => {
		const capture = framed();
		const gate = (obs: FrameObservation, at: number) => observeFrame(capture, obs, at);
		expect(gate({ ok: false, reason: 'blurry' }, 5000)).toMatchObject({
			captured: null,
			capture: { hint: 'blurry' }
		});
		expect(gate({ ...toward(0), embedding: unitVec(99) }, 5000)).toMatchObject({
			captured: null,
			capture: { hint: 'person_changed' }
		});
		expect(gate(toward(0, 4), 5000).capture).toMatchObject({ hint: 'turn_more' });
		expect(gate(toward(0, 60), 5000).capture).toMatchObject({ hint: 'turn_less' });
		// from straight ahead to 30 degrees in a tenth of a second
		expect(gate(toward(0, 30), 3100).capture).toMatchObject({ hint: 'too_fast' });
		// the frontal anchor needs a fully live face
		expect(observeFrame(initialCapture(), { ...straight, liveScore: 0.7 }, 1000)).toMatchObject({
			captured: null,
			capture: { hint: 'live_face_required' }
		});
		expect(observeFrame(initialCapture(), toward(90, 20), 1000).capture).toMatchObject({
			hint: 'look_straight'
		});
	});

	it('keeps the profile photo square around the face and inside the frame', () => {
		expect(photoCrop([500, 200, 200, 240], { width: 1280, height: 720 })).toEqual({
			x: 372,
			y: 92,
			size: 456
		});
		// a face at the corner slides the square in rather than leaving the frame
		expect(photoCrop([0, 0, 200, 200], { width: 1280, height: 720 })).toEqual({
			x: 0,
			y: 0,
			size: 380
		});
		// a face larger than the frame keeps the frame's height
		expect(photoCrop([300, 0, 500, 700], { width: 1280, height: 720 }).size).toBe(720);
	});
});

describe('the enrollment flow', () => {
	const rank: Record<Enrollment['_tag'], number> = {
		loading_model: 0,
		positioning: 1,
		scanning: 2,
		saving: 3,
		done: 4,
		failed: 4
	};

	it('moves forward only, to a finished profile', () => {
		let state = initialEnrollment();
		state = advanceEnrollment(state, { _tag: 'model_progress', ratio: 0.5 });
		state = advanceEnrollment(state, { _tag: 'model_progress', ratio: 0.3 });
		expect(state).toEqual({ _tag: 'loading_model', progress: 0.5 });
		expect(advanceEnrollment(state, { _tag: 'model_progress', ratio: 4 })).toEqual({
			_tag: 'loading_model',
			progress: 1
		});

		state = advanceEnrollment(state, { _tag: 'engine_ready' });
		expect(state).toEqual({ _tag: 'positioning', capture: initialCapture() });
		// a scan cannot be saved before it has turned
		expect(advanceEnrollment(state, { _tag: 'save_started', photo: 'data:photo' })).toBe(state);

		const turning = framed();
		assert.ok(turning._tag === 'turning');
		state = advanceEnrollment(state, { _tag: 'captured', capture: turning });
		expect(state._tag).toBe('scanning');
		// a framing capture never takes a scan back to positioning
		expect(advanceEnrollment(state, { _tag: 'captured', capture: initialCapture() })).toBe(state);

		state = advanceEnrollment(state, { _tag: 'save_started', photo: 'data:photo' });
		expect(state).toEqual({ _tag: 'saving', photo: 'data:photo' });
		expect(advanceEnrollment(state, { _tag: 'captured', capture: turning })).toBe(state);
		expect(advanceEnrollment(state, { _tag: 'restart' })).toBe(state);

		state = advanceEnrollment(state, { _tag: 'saved', outcome: 'committed' });
		expect(state).toEqual({ _tag: 'done', photo: 'data:photo', outcome: 'committed' });
		// done stays done: no later frame, failure or model event moves it
		for (const event of [
			{ _tag: 'engine_ready' },
			{ _tag: 'captured', capture: turning },
			{ _tag: 'failed', reason: { kind: 'save', message: 'late' } },
			{ _tag: 'model_progress', ratio: 0.2 }
		] satisfies EnrollmentEvent[])
			expect(advanceEnrollment(state, event)).toBe(state);

		// "Capture again" from done starts a fresh capture
		expect(advanceEnrollment(state, { _tag: 'restart' })).toEqual({
			_tag: 'positioning',
			capture: initialCapture()
		});
	});

	it('fails from any step before done, and retries the models only after they failed', () => {
		const failed = (kind: 'engine' | 'camera' | 'save') =>
			advanceEnrollment(initialEnrollment(), { _tag: 'failed', reason: { kind, message: kind } });
		expect(failed('camera')).toEqual({
			_tag: 'failed',
			reason: { kind: 'camera', message: 'camera' }
		});
		expect(advanceEnrollment(failed('engine'), { _tag: 'restart' })).toEqual(initialEnrollment());
		expect(advanceEnrollment(failed('camera'), { _tag: 'restart' })).toEqual({
			_tag: 'positioning',
			capture: initialCapture()
		});
	});

	it('never regresses under any sequence of events but restart', () => {
		const turning = framed();
		assert.ok(turning._tag === 'turning');
		const events: readonly EnrollmentEvent[] = [
			{ _tag: 'model_progress', ratio: 0.4 },
			{ _tag: 'engine_ready' },
			{ _tag: 'captured', capture: initialCapture() },
			{ _tag: 'captured', capture: turning },
			{ _tag: 'save_started', photo: 'data:photo' },
			{ _tag: 'saved', outcome: 'pending_approval' },
			{ _tag: 'failed', reason: { kind: 'save', message: 'x' } }
		];
		// a fixed pseudo-random walk over the events
		let seed = 7;
		let state = initialEnrollment();
		for (let i = 0; i < 2000; i += 1) {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			const event = events[seed % events.length];
			assert.ok(event !== undefined);
			const next = advanceEnrollment(state, event);
			expect(rank[next._tag]).toBeGreaterThanOrEqual(rank[state._tag]);
			if (state._tag === 'loading_model' && next._tag === 'loading_model')
				expect(next.progress ?? 0).toBeGreaterThanOrEqual(state.progress ?? 0);
			if (state._tag === 'scanning' && next._tag === 'scanning')
				expect(ringProgress(next.capture).filled).toBeGreaterThanOrEqual(
					ringProgress(state.capture).filled
				);
			state =
				(next._tag === 'done' || next._tag === 'failed') && seed % 5 === 0
					? advanceEnrollment(next, { _tag: 'restart' })
					: next;
		}
	});
});

describe("the enrolled photo is the profile's avatar", () => {
	const NOW = '2026-12-08T02:00:00.000Z';
	const PROFILE = idOf('employee_profile', uuid(4));
	const USER = idOf('sys_user', uuid(3));
	const seed = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(8000), {}, [], []);
	/** Synthetic JPEG bytes: the markers of an image, no picture of anyone. */
	const photo = {
		name: 'face.jpg',
		mime: 'image/jpeg',
		bytes: new Uint8Array([
			0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
			0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
		])
	};

	it.live(
		'saves the captured frame on the profile with the templates, and shows it while enrolled',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const self = yield* t.as(t.member(['employee'], { id: USER }));
				const uploaded = yield* self.upload('employee_profile.face_photo', photo);
				assert.ok(uploaded.kind === 'committed');
				const set = enrollmentChange(complete(), uploaded.output, Instant.unsafe(NOW));
				assert.ok(set !== null);
				expect(set.face_templates?.vectors.length).toBeGreaterThan(1);

				const before = (yield* storedQuery(t, {
					employee_profile: { where: { id: { eq: PROFILE } }, limit: 1 }
				})).employee_profile.rows[0];
				assert.ok(before !== undefined);
				expect(profilePhoto(before)).toBeNull();
				const written = yield* self.act({ 'employee_profile.update': [{ target: before, set }] });
				expect(written.kind).toBe('committed');

				const after = (yield* storedQuery(t, {
					employee_profile: { where: { id: { eq: PROFILE } }, limit: 1 }
				})).employee_profile.rows[0];
				assert.ok(after !== undefined);
				expect(after.face_enrollment_status).toBe('APPROVED');
				expect(profilePhoto(after)?.id).toBe(uploaded.output.id);
				// a rejected enrolment (back to NONE) shows initials again
				expect(profilePhoto({ ...after, face_enrollment_status: 'NONE' })).toBeNull();
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
