<script lang="ts">
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Clock, DateTime, Duration, Effect, Schedule, Schema } from 'effect';
	import type Human from '@vladmandic/human';
	import type { ActInput, Id } from '@norbital-ai/fuselage';
	import { file_ref } from '@norbital-ai/fuselage/page';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Checkbox, DescriptionHint, Button, Icon, Spinner } from '@norbital-ai/ui';
	import { Cluster, Columns, Frame, Grid, Imposter, Inline, Stack } from '@norbital-ai/ui/layout';
	import { KIOSK_LOOP_MS } from '../../../app/attendance/config.js';
	import { meanEmbedding } from '../../../app/attendance/embed.js';
	import {
		createAnalyseCanvas,
		drawVideoFrame,
		largestFace,
		missingFaceModels,
		sampleFromFace,
		showStream,
		openCamera,
		closeCamera,
		warmFaceEngine
	} from '../../../app/attendance/face.js';
	import {
		GUIDED_POSES,
		initialGuidedCapture,
		observePose,
		poseProgress,
		targetPose,
		type GuidedPose
	} from './guided_capture.js';
	import { kioskVoiceLanguage, type KioskPhraseKey } from '../../../app/attendance/phrases.js';
	import type { KioskSample } from '../../../app/attendance/sample.js';
	import { readKioskSettings } from '../../../app/attendance/settings.js';
	import { browserNarratorPlatform, createKioskNarrator } from '../../../app/attendance/voice.js';
	import { getErrorMessage } from '../../foundation.js';
	/**
	 * Guided face enrollment for one known person, opened from their profile.
	 *
	 * The identity is already answered by the record this mounts for, so the flow is three steps:
	 * capture, review, done. Capture is automatic, the way a phone enrolls a face: the flow asks for
	 * a pose, reads the face's rotation every frame, and takes the frame itself once the pose has
	 * been held inside its window with a readable descriptor. Five poses, one averaged descriptor.
	 *
	 * The write is one `employee_profile.update`: the averaged descriptor, the straight-on photo
	 * (uploaded first, only its file reference rides the write), the consent instant and the approved
	 * status. A pending or suspended enrollment is HR's to review and blocks a re-enrollment here.
	 */
	let {
		ctx,
		record,
		onsaved,
		onclose,
		self = false
	}: {
		ctx: PageContext;
		record: {
			readonly id: Id<'employee_profile'>;
			readonly revision: number;
			readonly face_enrollment_status?: unknown;
		};
		onsaved: (previewUrl: string) => void;
		onclose: () => void;
		/** The person enrols their own face: it waits for HR's approval before the kiosk matches it. */
		self?: boolean;
	} = $props();
	type Step = 'capture' | 'review' | 'done';
	const STEPS: readonly Step[] = ['capture', 'review', 'done'];
	const POSE_PHRASES: Readonly<Record<GuidedPose, KioskPhraseKey>> = {
		straight: 'enroll_straight',
		left: 'enroll_left',
		right: 'enroll_right',
		up: 'enroll_up',
		down: 'enroll_down'
	};
	const GUIDE_KEYS = {
		straight: 'face.guide_straight',
		left: 'face.guide_left',
		right: 'face.guide_right',
		up: 'face.guide_up',
		down: 'face.guide_down'
	} as const;
	const POSE_KEYS = {
		straight: 'face.pose_straight',
		left: 'face.pose_left',
		right: 'face.pose_right',
		up: 'face.pose_up',
		down: 'face.pose_down'
	} as const;
	/** No face for this long during capture is said once, then again after the next face. */
	const NO_FACE_AFTER_MS = 3000;
	const RING_RADIUS = 16;
	const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
	const settings = readKioskSettings();
	const narrator = createKioskNarrator(browserNarratorPlatform(), {
		language: kioskVoiceLanguage(ctx.locale),
		enabled: settings.voiceEnabled
	});
	const kinds = ctx.ui.kinds;
	type EngineState =
		| { readonly _tag: 'warming' }
		| { readonly _tag: 'ready' }
		| { readonly _tag: 'missing_models'; readonly models: readonly string[] }
		| { readonly _tag: 'fatal'; readonly message: string };
	type ReviewSubmission =
		| { readonly status: 'idle' }
		| { readonly status: 'submitting' }
		| { readonly status: 'failed'; readonly message: string };
	type FlowState =
		| { readonly step: 'capture'; readonly error: string | null }
		| { readonly step: 'review'; readonly submission: ReviewSubmission }
		| { readonly step: 'done'; readonly pendingApproval: boolean };
	let flow = $state<FlowState>({ step: 'capture', error: null });
	let engineState = $state<EngineState>({ _tag: 'warming' });
	let guided = $state(initialGuidedCapture());
	let samples = $state<Partial<Record<GuidedPose, KioskSample>>>({});
	/** The loop's clock, so the progress rings animate between frames. */
	let now = $state(0);
	let consent = $state(false);
	const submitting = $derived(flow.step === 'review' && flow.submission.status === 'submitting');
	/** A pending or suspended enrollment is HR's to review; the command would refuse it. */
	let blocked = $derived(
		record.face_enrollment_status === 'PENDING' || record.face_enrollment_status === 'SUSPENDED'
	);
	/** Imperative handles and bookkeeping nothing renders from: plain fields, not state. */
	const handles: {
		videoNode: HTMLVideoElement | null;
		stream: MediaStream | null;
		engine: Human | null;
		canvas: HTMLCanvasElement | null;
		inFlight: boolean;
		absentSince: number;
		absentSpoken: boolean;
		spokenPose: GuidedPose | null;
		disposed: boolean;
	} = {
		videoNode: null,
		stream: null,
		engine: null,
		canvas: null,
		inFlight: false,
		absentSince: 0,
		absentSpoken: false,
		spokenPose: null,
		disposed: false
	};
	const target = $derived(targetPose(guided));
	const complete = $derived(guided.captured.length === GUIDED_POSES.length);
	const capturedCount = $derived(guided.captured.length);
	const orderedSamples = $derived(
		GUIDED_POSES.flatMap((pose) => {
			const sample = samples[pose];
			return sample === undefined ? [] : [sample];
		})
	);
	const guidance = $derived(
		engineState._tag === 'fatal'
			? engineState.message
			: engineState._tag === 'missing_models'
				? ctx.t('face.engine_unavailable', { models: engineState.models.join(', ') })
				: engineState._tag === 'warming'
					? ctx.t('face.preparing')
					: target === null
						? ctx.t('face.captured', { count: capturedCount, total: GUIDED_POSES.length })
						: !guided.facePresent
							? ctx.t('face.guide_no_face')
							: ctx.t(GUIDE_KEYS[target])
	);
	const poseLabel = (pose: GuidedPose): string => ctx.t(POSE_KEYS[pose]);
	const stopCamera = () => {
		closeCamera(handles.stream);
		handles.stream = null;
	};
	$effect(() => {
		narrator.setLanguage(kioskVoiceLanguage(ctx.locale));
	});
	const restartCapture = () => {
		guided = initialGuidedCapture();
		samples = {};
		handles.spokenPose = null;
		handles.absentSince = 0;
		handles.absentSpoken = false;
		consent = false;
		flow = { step: 'capture', error: null };
	};
	class EnrollmentFailed extends Schema.TaggedError<EnrollmentFailed>()('EnrollmentFailed', {
		message: Schema.String
	}) {}
	const enrollmentFailed = (cause: unknown) =>
		new EnrollmentFailed({ message: getErrorMessage(cause) });
	const startCapture = Effect.fnUntraced(function* (node: HTMLVideoElement) {
		handles.videoNode = node;
		handles.disposed = false;
		engineState = { _tag: 'warming' };
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				handles.disposed = true;
				handles.videoNode = null;
				narrator.stop();
			})
		);
		const stream = yield* Effect.acquireRelease(openCamera('user'), (stream) =>
			Effect.sync(() => {
				closeCamera(stream);
				handles.stream = null;
			})
		);
		handles.stream = stream;
		showStream(node, stream);
		const engine = yield* Effect.acquireRelease(warmFaceEngine(), (engine) =>
			Effect.sync(() => {
				engine.reset();
				handles.engine = null;
			})
		);
		handles.engine = engine;
		const prepared = yield* Effect.try({
			try: () => ({ canvas: createAnalyseCanvas(), missing: missingFaceModels(engine) }),
			catch: enrollmentFailed
		});
		handles.canvas = prepared.canvas;
		engineState =
			prepared.missing.length === 0
				? { _tag: 'ready' }
				: { _tag: 'missing_models', models: prepared.missing };
	});
	/**
	 * One frame: the largest face's rotation goes to the pose machine, and the frame that completes
	 * a pose's hold becomes that pose's sample. Guidance is spoken when the target changes.
	 */
	const tick = Effect.fnUntraced(function* () {
		if (
			flow.step !== 'capture' ||
			engineState._tag !== 'ready' ||
			handles.engine === null ||
			handles.canvas === null ||
			handles.videoNode === null ||
			handles.inFlight ||
			!drawVideoFrame(handles.videoNode, handles.canvas)
		)
			return;
		const engine = handles.engine,
			canvas = handles.canvas;
		handles.inFlight = true;
		return yield* Effect.gen(function* () {
			const started = yield* Clock.monotonicTimeNanos;
			const result = yield* Effect.tryPromise({
				try: () => engine.detect(canvas),
				catch: enrollmentFailed
			});
			if (handles.disposed) return;
			const face = largestFace(result.face ?? []);
			const nowMs = yield* Clock.currentTimeMillis;
			const observed = observePose(
				guided,
				face === undefined
					? null
					: { angle: face.rotation?.angle ?? null, embedding: face.embedding !== undefined },
				nowMs
			);
			guided = observed.state;
			now = nowMs;
			if (face === undefined) {
				if (handles.absentSince === 0) handles.absentSince = nowMs;
				else if (!handles.absentSpoken && nowMs - handles.absentSince >= NO_FACE_AFTER_MS) {
					handles.absentSpoken = true;
					narrator.say('enroll_no_face');
				}
			} else {
				handles.absentSince = 0;
				handles.absentSpoken = false;
			}
			if (observed.capture !== null && face !== undefined) {
				const sample = sampleFromFace(
					face,
					canvas,
					Duration.toMillis(Duration.nanos((yield* Clock.monotonicTimeNanos) - started))
				);
				if (sample !== null) samples = { ...samples, [observed.capture]: sample };
			}
			const next = targetPose(guided);
			if (next === null) {
				narrator.say('enroll_done');
				flow = { step: 'review', submission: { status: 'idle' } };
			} else if (next !== handles.spokenPose && face !== undefined) {
				handles.spokenPose = next;
				const phrase = POSE_PHRASES[next];
				if (phrase !== undefined) narrator.say(phrase);
			}
		}).pipe(
			Effect.catch((failure) =>
				Effect.sync(() => {
					if (!handles.disposed && flow.step === 'capture')
						flow = { step: 'capture', error: getErrorMessage(failure) };
				})
			),
			Effect.ensuring(
				Effect.sync(() => {
					handles.inFlight = false;
				})
			)
		);
	});
	const attachVideo = attach<HTMLVideoElement>((node) =>
		Effect.gen(function* () {
			yield* startCapture(node);
			yield* tick().pipe(Effect.repeat(Schedule.spaced(KIOSK_LOOP_MS)));
		}).pipe(
			Effect.catch((failure) =>
				Effect.sync(() => {
					engineState = { _tag: 'fatal', message: getErrorMessage(failure) };
				})
			)
		)
	);
	const canvasToFile = (source: HTMLCanvasElement) =>
		Effect.callback<File, EnrollmentFailed>((resume) => {
			source.toBlob(
				(blob) =>
					resume(
						blob === null
							? Effect.fail(enrollmentFailed('Snapshot encoding failed.'))
							: Effect.succeed(new File([blob], 'face.jpg', { type: 'image/jpeg' }))
					),
				'image/jpeg',
				0.8
			);
		});
	const finish = (previewUrl: string) => {
		stopCamera();
		flow = { step: 'done', pendingApproval: false };
		onsaved(previewUrl);
	};
	/** Upload the straight-on snapshot, then enrol the averaged descriptor with it. */
	const enroll = () => {
		if (!consent || !complete || flow.step !== 'review' || submitting) return;
		const photo = samples.straight ?? orderedSamples[0];
		if (photo === undefined) return;
		flow = { step: 'review', submission: { status: 'submitting' } };
		const target = { id: record.id, revision: record.revision };
		const vectors = orderedSamples.map((sample: KioskSample) => sample.vector);
		const enrollFace = Effect.fnUntraced(function* () {
			const embedding = yield* Effect.try({
				try: () => meanEmbedding(vectors),
				catch: enrollmentFailed
			});
			const upload = kinds.upload;
			if (upload === undefined)
				return yield* Effect.fail(enrollmentFailed(ctx.t('face.upload_unavailable')));
			const file = yield* canvasToFile(photo.canvas);
			const facePhoto = yield* upload(file, 'employee_profile.face_photo');
			const now = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
			const payload: ActInput<'employee_profile.update'> = [
				{
					target,
					set: {
						face_embedding: embedding,
						face_photo: file_ref(facePhoto),
						face_consent_at: now,
						face_enrolled_at: now,
						face_enrollment_status: self ? 'PENDING' : 'APPROVED'
					}
				}
			];
			const outcome = yield* ctx.act({ 'employee_profile.update': payload });
			if (handles.disposed) return;
			if (outcome.kind === 'pending_approval') {
				stopCamera();
				flow = { step: 'done', pendingApproval: true };
			} else if (outcome.kind === 'committed' && self) {
				// saved, and HR approves it before the kiosk uses it
				stopCamera();
				flow = { step: 'done', pendingApproval: true };
			} else if (outcome.kind === 'committed') finish(photo.dataUrl);
		});
		fork(
			enrollFace().pipe(
				Effect.catch((failure) =>
					Effect.sync(() => {
						if (!handles.disposed && flow.step === 'review')
							flow = {
								step: 'review',
								submission: { status: 'failed', message: getErrorMessage(failure) }
							};
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						if (flow.step === 'review' && flow.submission.status === 'submitting')
							flow = { step: 'review', submission: { status: 'idle' } };
					})
				)
			)
		);
	};
</script>

<Stack gap="md" data-face-enroll-step={flow.step}>
	<Columns as="ol" count={3} gap="sm" collapse="none" aria-label={ctx.t('face.progress')}>
		{#each STEPS as name, index (name)}
			<li
				class="border-t-2 pt-2 text-meta {index <= STEPS.indexOf(flow.step)
					? 'border-primary text-foreground'
					: 'border-border'}"
			>
				{ctx.t(`face.step_${name}`)}
			</li>
		{/each}
	</Columns>
	<!-- Steps hide with the `hidden` attribute rather than an `{#if}`, so the camera loop and
		the captures survive step changes. -->
	<Stack hidden={flow.step !== 'capture'} gap="md">
		<Frame ratio="widescreen" class="relative w-full rounded-md bg-foreground">
			<video {@attach attachVideo} playsinline autoplay muted class="-scale-x-100"></video>
			{#if engineState._tag === 'warming'}
				<Imposter placement="fill" class="bg-black/40">
					<Inline justify="center" size="fill">
						<Spinner class="size-8 text-white" label={ctx.t('face.preparing')} />
					</Inline>
				</Imposter>
			{/if}
			<Imposter placement="bottom" class="p-3">
				<p
					class="rounded-lg bg-black/65 px-4 py-2 text-center text-sm font-medium text-white"
					role="status"
					aria-live="polite"
					data-pose-target={target ?? ''}
				>
					{guidance}
				</p>
			</Imposter>
		</Frame>
		<Grid as="ol" tracks="repeat(5, minmax(0, 1fr))" gap="sm" aria-label={ctx.t('face.poses')}>
			{#each GUIDED_POSES as pose (pose)}
				{@const progress = poseProgress(guided, pose, now)}
				{@const done = guided.captured.includes(pose)}
				<Stack
					as="li"
					gap="xs"
					align="center"
					class="text-meta {pose === target ? 'text-foreground' : ''}"
					data-pose={pose}
					data-pose-progress={done
						? 1
						: new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(progress)}
				>
					<svg viewBox="0 0 40 40" class="size-10" aria-hidden="true">
						<circle
							cx="20"
							cy="20"
							r={RING_RADIUS}
							fill="none"
							stroke="currentColor"
							stroke-opacity="0.2"
							stroke-width="3"
						/>
						<circle
							cx="20"
							cy="20"
							r={RING_RADIUS}
							fill="none"
							class={done ? 'text-success' : 'text-primary'}
							stroke="currentColor"
							stroke-width="3"
							stroke-linecap="round"
							stroke-dasharray={RING_LENGTH}
							stroke-dashoffset={RING_LENGTH * (1 - progress)}
							transform="rotate(-90 20 20)"
						/>
						{#if done}
							<path
								d="M13 20.5l4.5 4.5L27 15.5"
								fill="none"
								class="text-success"
								stroke="currentColor"
								stroke-width="3"
								stroke-linecap="round"
								stroke-linejoin="round"
							/>
						{/if}
					</svg>
					<span>{poseLabel(pose)}</span>
				</Stack>
			{/each}
		</Grid>
		{#if flow.step === 'capture' && flow.error !== null}<p
				role="alert"
				class="text-sm text-destructive"
			>
				{flow.error}
			</p>{/if}
		<Inline justify="end" class="border-t pt-4">
			<Button variant="ghost" onclick={onclose}>{ctx.t('face.cancel')}</Button>
		</Inline>
	</Stack>

	<Stack hidden={flow.step !== 'review'} gap="md">
		<Grid as="ul" tracks="repeat(5, minmax(0, 1fr))" gap="sm" aria-label={ctx.t('face.captures')}>
			{#each GUIDED_POSES as pose (pose)}
				{@const sample = samples[pose]}
				<li class="rounded-lg border bg-background">
					{#if sample !== undefined}
						<Frame ratio="widescreen" class="rounded-t-lg">
							<img class="-scale-x-100" src={sample.dataUrl} alt={poseLabel(pose)} />
						</Frame>
					{/if}
					<p class="px-2 py-1 text-center text-meta">{poseLabel(pose)}</p>
				</li>
			{/each}
		</Grid>
		<div class="flex items-center gap-2">
			<label
				for="face-enroll-consent"
				class="flex-1 rounded-lg border bg-background p-4 text-sm font-medium"
			>
				<Inline as="span" gap="sm">
					<Checkbox id="face-enroll-consent" bind:checked={consent} />
					{ctx.t('face.consent')}
				</Inline>
			</label><DescriptionHint text={ctx.t('face.review_description')} />
		</div>
		{#if blocked}
			<p role="note" class="text-sm text-warning-foreground">
				{record.face_enrollment_status === 'PENDING'
					? ctx.t('face.status_pending')
					: ctx.t('face.status_suspended')}
			</p>
		{/if}
		{#if flow.step === 'review' && flow.submission.status === 'failed'}<p
				role="alert"
				class="text-sm text-destructive"
			>
				{flow.submission.message}
			</p>{/if}
		<Cluster justify="between" gap="sm" class="border-t pt-4">
			<Button variant="ghost" onclick={restartCapture} disabled={submitting}>
				<Icon name="lucide:rotate-ccw" class="size-4" />
				{ctx.t('face.recapture')}
			</Button>
			<Button
				type="button"
				disabled={submitting || !consent || !complete || blocked}
				onclick={() => void enroll()}
			>
				{#if submitting}
					<Icon name="lucide:loader-circle" class="size-4 animate-spin" />
				{/if}
				{submitting ? ctx.t('face.enrolling') : ctx.t('face.enroll')}
			</Button>
		</Cluster>
	</Stack>

	<Stack hidden={flow.step !== 'done'} gap="md">
		{#if flow.step === 'done'}
			<Inline
				align="start"
				gap="sm"
				class={flow.pendingApproval
					? 'rounded-lg bg-muted p-4 text-muted-foreground'
					: 'rounded-lg bg-success/10 p-4 text-success'}
				role="status"
			>
				<Icon
					name={flow.pendingApproval ? 'lucide:clock' : 'lucide:circle-check'}
					class="mt-0.5 size-5 shrink-0"
				/>
				<p class="text-sm font-medium">
					{ctx.t(flow.pendingApproval ? 'offboarding.pending' : 'face.saved')}
				</p>
			</Inline>
		{/if}
		<Inline justify="end" class="border-t pt-4">
			<Button onclick={onclose}>{ctx.t('face.close')}</Button>
		</Inline>
	</Stack>
</Stack>
