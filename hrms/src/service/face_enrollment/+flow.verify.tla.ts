// Direct-import formal verification of the forward-only face enrollment flow state machine (`./+service.ts`).
import {
	advanceEnrollment,
	initialCapture,
	initialEnrollment,
	type Enrollment,
	type EnrollmentEvent,
	type Framing,
	type Turning
} from './+service.ts';

type FlowTag = Enrollment['_tag'];
type ProgressBucket = -1 | 0 | 5 | 10;
type FailKind = 'none' | 'engine' | 'camera' | 'save';
type OutcomeKind = 'none' | 'committed' | 'pending_approval';
type FlowAction =
	| 'progress_low'
	| 'progress_high'
	| 'engine_ready'
	| 'capture_framing'
	| 'capture_turning'
	| 'save_started'
	| 'saved_committed'
	| 'saved_pending'
	| 'fail_engine'
	| 'fail_camera'
	| 'fail_save'
	| 'restart';

const SAMPLE_FRAMING: Framing = initialCapture();
const SAMPLE_TURNING: Turning = {
	_tag: 'turning',
	frontal: [],
	anchor: [1],
	turned: [],
	pose: null,
	hint: null
};

const stageRank = (t: FlowTag): number =>
	t === 'loading_model'
		? 0
		: t === 'positioning'
			? 1
			: t === 'scanning'
				? 2
				: t === 'saving'
					? 3
					: t === 'done'
						? 4
						: 5;

const buildState = (t: FlowTag, p: ProgressBucket, fk: FailKind, out: OutcomeKind): Enrollment => {
	switch (t) {
		case 'loading_model':
			return { _tag: 'loading_model', progress: p < 0 ? null : p / 10 };
		case 'positioning':
			return { _tag: 'positioning', capture: SAMPLE_FRAMING };
		case 'scanning':
			return { _tag: 'scanning', capture: SAMPLE_TURNING };
		case 'saving':
			return { _tag: 'saving', photo: 'data:image/jpeg;base64,ok' };
		case 'done':
			return {
				_tag: 'done',
				photo: 'data:image/jpeg;base64,ok',
				outcome: out === 'pending_approval' ? 'pending_approval' : 'committed'
			};
		case 'failed':
			return {
				_tag: 'failed',
				reason: { kind: fk === 'none' ? 'camera' : fk, message: 'err' }
			};
	}
};

const eventFor = (action: FlowAction): EnrollmentEvent => {
	switch (action) {
		case 'progress_low':
			return { _tag: 'model_progress', ratio: 0.5 };
		case 'progress_high':
			return { _tag: 'model_progress', ratio: 1.0 };
		case 'engine_ready':
			return { _tag: 'engine_ready' };
		case 'capture_framing':
			return { _tag: 'captured', capture: SAMPLE_FRAMING };
		case 'capture_turning':
			return { _tag: 'captured', capture: SAMPLE_TURNING };
		case 'save_started':
			return { _tag: 'save_started', photo: 'data:image/jpeg;base64,ok' };
		case 'saved_committed':
			return { _tag: 'saved', outcome: 'committed' };
		case 'saved_pending':
			return { _tag: 'saved', outcome: 'pending_approval' };
		case 'fail_engine':
			return { _tag: 'failed', reason: { kind: 'engine', message: 'err' } };
		case 'fail_camera':
			return { _tag: 'failed', reason: { kind: 'camera', message: 'err' } };
		case 'fail_save':
			return { _tag: 'failed', reason: { kind: 'save', message: 'err' } };
		case 'restart':
			return { _tag: 'restart' };
	}
};

let tag: FlowTag = 'loading_model';
let progress: ProgressBucket = -1;
let failKind: FailKind = 'none';
let outcome: OutcomeKind = 'none';
let transitionInvariantOk = true;

export function stepEnrollment(action: FlowAction) {
	const before = buildState(tag, progress, failKind, outcome);
	const after = advanceEnrollment(before, eventFor(action));

	if (action === 'restart') {
		if (before._tag === 'failed' && before.reason.kind === 'engine') {
			if (after._tag !== 'loading_model' || after.progress !== null) transitionInvariantOk = false;
		} else if (before._tag === 'done' || before._tag === 'failed') {
			if (after._tag !== 'positioning') transitionInvariantOk = false;
		} else if (after._tag !== before._tag) {
			transitionInvariantOk = false;
		}
	} else {
		// Non-restart events never regress phase, never escape terminal states, and never drop model progress.
		if (stageRank(after._tag) < stageRank(before._tag)) transitionInvariantOk = false;
		if ((before._tag === 'done' || before._tag === 'failed') && after._tag !== before._tag)
			transitionInvariantOk = false;
		if (
			before._tag === 'loading_model' &&
			after._tag === 'loading_model' &&
			before.progress !== null &&
			(after.progress === null || after.progress < before.progress)
		) {
			transitionInvariantOk = false;
		}
	}

	tag = after._tag;
	if (after._tag === 'loading_model') {
		progress =
			after.progress === null ? -1 : after.progress >= 1 ? 10 : after.progress >= 0.5 ? 5 : 0;
		failKind = 'none';
		outcome = 'none';
	} else if (after._tag === 'failed') {
		progress = -1;
		failKind = after.reason.kind;
		outcome = 'none';
	} else if (after._tag === 'done') {
		progress = -1;
		failKind = 'none';
		outcome = after.outcome;
	} else {
		progress = -1;
		failKind = 'none';
		outcome = 'none';
	}
}

/** `advanceEnrollment` moves strictly forward, keeps model progress monotonic, and restarts only from terminal states. */
export function enrollmentFlowForwardOnlyAndRestartSafe() {
	const init = initialEnrollment();
	if (init._tag !== 'loading_model' || init.progress !== null) return false;
	if (!transitionInvariantOk) return false;
	if (tag === 'done' && outcome === 'none') return false;
	if (tag === 'failed' && failKind === 'none') return false;
	if (tag !== 'loading_model' && progress !== -1) return false;
	return true;
}
