<script lang="ts">
	/**
	 * Face enrollment for Self-Service and HR alike: one flow, one state (`Enrollment`), forward only.
	 *
	 * Loading the model shows its real download progress while the camera warms up; positioning locks three steady
	 * frontal frames; scanning fills one ring, sector by sector in order, as the head turns toward the dot; saving
	 * uploads the best frontal frame as the profile photo with the templates; done shows that photo with a check.
	 * "Capture again" is offered only once it is done or has failed.
	 */
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Clock, Effect, Result, Schedule, Schema } from 'effect';
	import { Instant, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon } from '@norbital-ai/ui';
	import { Cluster, Frame, Stack } from '@norbital-ai/ui/layout';
	import type Human from '@vladmandic/human';
	import { assessFaceQuality } from '../../../app/attendance/align.js';
	import {
		loadAntiSpoof,
		releaseAntiSpoof,
		scoreAntiSpoof
	} from '../../../app/attendance/anti_spoof.js';
	import {
		extractArcFaceEmbedding,
		loadArcFace,
		releaseArcFace
	} from '../../../app/attendance/arcface.js';
	import { KIOSK_LOOP_MS } from '../../../app/attendance/config.js';
	import {
		alignFaceFromCanvas,
		closeCamera,
		createAnalyseCanvas,
		drawVideoFrame,
		FaceUnavailable,
		largestFace,
		missingFaceModels,
		openCamera,
		showStream,
		unpaddedFaceBox,
		warmFaceEngine
	} from '../../../app/attendance/face.js';
	import ModelStatus from '../../../app/attendance/model_status.svelte';
	import { kioskVoiceLanguage, type KioskPhraseKey } from '../../../app/attendance/phrases.js';
	import { readKioskSettings } from '../../../app/attendance/settings.js';
	import { browserNarratorPlatform, createKioskNarrator } from '../../../app/attendance/voice.js';
	import { getErrorMessage } from '../../foundation.js';
	import {
		advanceEnrollment,
		enrollmentChange,
		headAngle,
		initialEnrollment,
		isWarningHint,
		observeFrame,
		photoCrop,
		ringProgress,
		sectorAngle,
		type CaptureHint,
		type Complete,
		type Enrollment,
		type EnrollmentEvent,
		type FrameObservation
	} from './guided_capture.js';

	let {
		ctx,
		record,
		onclose
	}: {
		ctx: PageContext;
		record: {
			readonly id: Id<'employee_profile'>;
			readonly revision: number;
			readonly name: string;
		};
		onclose: () => void;
	} = $props();

	type Engines = {
		readonly human: Human;
		readonly arcFace: Effect.Success<ReturnType<typeof loadArcFace>>;
		readonly antiSpoof: Effect.Success<ReturnType<typeof loadAntiSpoof>>;
		readonly analyse: HTMLCanvasElement;
		readonly crop: HTMLCanvasElement;
	};
	type Capturing = Extract<Enrollment, { _tag: 'positioning' | 'scanning' }>;

	class EnrollmentFailed extends Schema.TaggedError<EnrollmentFailed>()('EnrollmentFailed', {
		message: Schema.String
	}) {}

	/** The photo keeps at most this many pixels a side. */
	const PHOTO_PX = 512;
	/** The ring's radius in its 100-unit box. */
	const RING_R = 46;
	/** Spoken once as the next sector reaches each quarter of the ring (mirrored: the person's right is on the right). */
	const QUARTER_CUES: Readonly<Record<number, KioskPhraseKey>> = {
		0: 'enroll_up',
		2: 'enroll_right',
		4: 'enroll_down',
		6: 'enroll_left'
	};

	const narrator = createKioskNarrator(browserNarratorPlatform(), {
		language: kioskVoiceLanguage(ctx.locale),
		enabled: readKioskSettings().voiceEnabled
	});
	watch(
		() => ctx.locale,
		(locale) => narrator.setLanguage(kioskVoiceLanguage(locale))
	);

	let enrollment = $state.raw<Enrollment>(initialEnrollment());
	/** Bumped to load the models afresh after they failed. */
	let attempt = $state(0);
	const dispatch = (event: EnrollmentEvent) => {
		enrollment = advanceEnrollment(enrollment, event);
	};

	// what the frame loop works with: never rendered, so never reactive
	let engines: Engines | null = null;
	let video: HTMLVideoElement | null = null;
	let lastFrameTime = -1;
	let photo: HTMLCanvasElement | null = null;

	const cue = $derived.by((): KioskPhraseKey | null => {
		switch (enrollment._tag) {
			case 'positioning':
				return 'enroll_straight';
			case 'scanning':
				return QUARTER_CUES[enrollment.capture.turned.length] ?? null;
			case 'done':
				return 'enroll_done';
			default:
				return null;
		}
	});
	watch(
		() => cue,
		(next) => {
			if (next !== null) narrator.say(next);
		}
	);

	const progress = $derived(
		enrollment._tag === 'positioning' || enrollment._tag === 'scanning'
			? ringProgress(enrollment.capture)
			: null
	);
	const hint = $derived<CaptureHint | null>(
		enrollment._tag === 'positioning' || enrollment._tag === 'scanning'
			? enrollment.capture.hint
			: null
	);
	const warning = $derived(isWarningHint(hint));

	const ringPoint = (deg: number) => {
		const rad = (deg * Math.PI) / 180;
		return { x: 50 + RING_R * Math.sin(rad), y: 50 - RING_R * Math.cos(rad) };
	};
	/** The next sector to fill and where the head points now, both on the ring; only while scanning. */
	const markers = $derived.by(() => {
		if (enrollment._tag !== 'scanning') return null;
		const pose = enrollment.capture.pose;
		return {
			next: ringPoint(sectorAngle(enrollment.capture.turned.length)),
			head:
				pose === null || Math.hypot(pose.yawDeg, pose.pitchDeg) < 4
					? null
					: ringPoint(headAngle(pose.yawDeg, pose.pitchDeg))
		};
	});

	const hintText = (value: CaptureHint): string => {
		switch (value) {
			case 'no_face':
				return ctx.t('face.blocker_no_face');
			case 'multiple_faces':
				return ctx.t('face.blocker_multiple_faces');
			case 'low_confidence':
			case 'off_center':
				return ctx.t('face.blocker_center');
			case 'too_far':
				return ctx.t('face.blocker_too_far');
			case 'too_close':
				return ctx.t('face.blocker_too_close');
			case 'tilted_head':
				return ctx.t('face.blocker_level_head');
			case 'blurry':
				return ctx.t('face.blocker_blurry');
			case 'too_dark':
				return ctx.t('face.blocker_too_dark');
			case 'too_bright':
				return ctx.t('face.blocker_too_bright');
			case 'uneven_lighting':
				return ctx.t('face.blocker_uneven_lighting');
			case 'eyes_occluded':
				return ctx.t('face.blocker_eyes_occluded');
			case 'flat_surface':
			case 'live_face_required':
				return ctx.t('face.blocker_live_face');
			case 'too_fast':
				return ctx.t('face.blocker_too_fast');
			case 'person_changed':
				return ctx.t('face.blocker_person_changed');
			case 'look_straight':
				return ctx.t('face.guide_straight');
			case 'turn_more':
				return ctx.t('face.guide_turn_more');
			case 'turn_less':
				return ctx.t('face.blocker_tilt_less');
			case 'follow_marker':
				return ctx.t('face.guide_follow');
		}
	};
	const guidance = $derived(
		hint !== null
			? hintText(hint)
			: enrollment._tag === 'scanning'
				? ctx.t('face.guide_follow')
				: ctx.t('face.guide_position')
	);

	/** The best frontal frame, square around the face, from the camera's full resolution. */
	const takePhoto = (
		source: HTMLVideoElement,
		analysed: HTMLCanvasElement,
		box: readonly number[]
	) => {
		const scale = source.videoWidth / analysed.width;
		const [x = 0, y = 0, width = 0, height = 0] = box.map((v) => v * scale);
		const crop = photoCrop([x, y, width, height], {
			width: source.videoWidth,
			height: source.videoHeight
		});
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = Math.min(PHOTO_PX, crop.size);
		canvas
			.getContext('2d')
			?.drawImage(source, crop.x, crop.y, crop.size, crop.size, 0, 0, canvas.width, canvas.height);
		return canvas;
	};

	const canvasFile = (canvas: HTMLCanvasElement) =>
		Effect.callback<File, EnrollmentFailed>((resume) => {
			canvas.toBlob(
				(blob) =>
					resume(
						blob === null
							? Effect.fail(new EnrollmentFailed({ message: ctx.t('face.capture_incomplete') }))
							: Effect.succeed(new File([blob], 'face.jpg', { type: 'image/jpeg' }))
					),
				'image/jpeg',
				0.88
			);
		});

	const save = (capture: Complete) => {
		const shot = photo;
		if (shot === null) {
			dispatch({
				_tag: 'failed',
				reason: { kind: 'save', message: ctx.t('face.capture_incomplete') }
			});
			return;
		}
		dispatch({ _tag: 'save_started', photo: shot.toDataURL('image/jpeg', 0.88) });
		fork(
			Effect.gen(function* () {
				const stored = yield* ctx.upload(yield* canvasFile(shot), 'employee_profile.face_photo');
				const set = enrollmentChange(
					capture,
					stored,
					Instant.fromEpochMillis(yield* Clock.currentTimeMillis)
				);
				if (set === null)
					return yield* new EnrollmentFailed({ message: ctx.t('face.capture_incomplete') });
				const outcome = yield* ctx.act({
					'employee_profile.update': [{ target: { id: record.id, revision: record.revision }, set }]
				});
				dispatch({
					_tag: 'saved',
					outcome: outcome.kind === 'pending_approval' ? 'pending_approval' : 'committed'
				});
			}),
			(failure) =>
				dispatch({ _tag: 'failed', reason: { kind: 'save', message: getErrorMessage(failure) } })
		);
	};

	/** Apply one analysed frame, unless the flow moved on while it was analysed. */
	const apply = (
		from: Capturing,
		obs: FrameObservation,
		nowMs: number,
		face?: {
			readonly source: HTMLVideoElement;
			readonly analysed: HTMLCanvasElement;
			readonly box: readonly number[];
		}
	) => {
		if (enrollment !== from) return;
		const step = observeFrame(from.capture, obs, nowMs);
		if (step.captured?.kind === 'frontal' && step.captured.best && face !== undefined)
			photo = takePhoto(face.source, face.analysed, face.box);
		if (step.capture._tag === 'complete') save(step.capture);
		else dispatch({ _tag: 'captured', capture: step.capture });
	};

	const tick = Effect.fnUntraced(function* () {
		const current = enrollment;
		const loaded = engines;
		const source = video;
		if (
			(current._tag !== 'positioning' && current._tag !== 'scanning') ||
			loaded === null ||
			source === null ||
			source.currentTime === lastFrameTime ||
			!drawVideoFrame(source, loaded.analyse)
		)
			return;
		lastFrameTime = source.currentTime;
		const { human, arcFace, antiSpoof, analyse, crop } = loaded;
		const result = yield* Effect.tryPromise({
			try: () => human.detect(analyse),
			catch: (cause) => new FaceUnavailable({ message: getErrorMessage(cause) })
		});
		const nowMs = yield* Clock.currentTimeMillis;
		const detected = result.face ?? [];
		const face = largestFace(detected);
		if (face?.box === undefined || face.mesh === undefined)
			return apply(current, { ok: false, reason: 'no_face' }, nowMs);
		const aligned = alignFaceFromCanvas(analyse, face.mesh);
		const angle = face.rotation?.angle;
		if (aligned === null || angle === undefined)
			return apply(current, { ok: false, reason: 'low_confidence' }, nowMs);
		const box = unpaddedFaceBox(face.box);
		const quality = assessFaceQuality({
			faceCount: detected.length,
			score: face.score,
			box,
			imageWidth: analyse.width,
			imageHeight: analyse.height,
			fivePoints: aligned.fivePoints,
			mesh: face.mesh,
			rollDeg: (angle.roll * 180) / Math.PI,
			rawRgba112: aligned.rawRgba112,
			angled: current._tag === 'scanning'
		});
		if (!quality.ok) return apply(current, { ok: false, reason: quality.reason }, nowMs);
		const liveScore = yield* scoreAntiSpoof(antiSpoof, analyse, box, crop);
		const embedding = yield* extractArcFaceEmbedding(arcFace, aligned.rawRgba112);
		apply(
			current,
			{
				ok: true,
				yawRad: angle.yaw,
				pitchRad: angle.pitch,
				qualityScore: quality.qualityScore,
				liveScore,
				embedding
			},
			nowMs,
			{ source, analysed: analyse, box }
		);
	});

	/** The models, loaded once for the sheet; their download's bytes are the progress shown. */
	const loadEngines = attach<HTMLElement>(() =>
		Effect.gen(function* () {
			const loaded = yield* Effect.all(
				{
					human: Effect.acquireRelease(warmFaceEngine(), (human) =>
						Effect.sync(() => human.reset())
					),
					arcFace: Effect.result(
						Effect.acquireRelease(
							loadArcFace((ratio) => dispatch({ _tag: 'model_progress', ratio })),
							releaseArcFace
						)
					),
					antiSpoof: Effect.result(Effect.acquireRelease(loadAntiSpoof(), releaseAntiSpoof))
				},
				{ concurrency: 'unbounded' }
			);
			const missing = missingFaceModels(loaded.human);
			if (Result.isFailure(loaded.arcFace)) missing.push('ArcFace-R50');
			if (Result.isFailure(loaded.antiSpoof)) missing.push('MiniFASNet');
			if (
				Result.isFailure(loaded.arcFace) ||
				Result.isFailure(loaded.antiSpoof) ||
				missing.length > 0
			)
				return dispatch({
					_tag: 'failed',
					reason: {
						kind: 'engine',
						message: ctx.t('face.engine_unavailable', { models: missing.join(', ') })
					}
				});
			const crop = document.createElement('canvas');
			crop.width = crop.height = 80;
			engines = {
				human: loaded.human,
				arcFace: loaded.arcFace.success,
				antiSpoof: loaded.antiSpoof.success,
				analyse: createAnalyseCanvas(),
				crop
			};
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					engines = null;
					narrator.stop();
				})
			);
			dispatch({ _tag: 'engine_ready' });
			yield* Effect.never;
		}).pipe(
			Effect.catch((failure) =>
				Effect.sync(() =>
					dispatch({
						_tag: 'failed',
						reason: { kind: 'engine', message: getErrorMessage(failure) }
					})
				)
			)
		)
	);

	/** The camera, open while capturing (from the model's load on), and the frame loop on it. */
	const attachCamera = attach<HTMLVideoElement>((node) =>
		Effect.gen(function* () {
			const stream = yield* Effect.acquireRelease(openCamera('user'), (stream) =>
				Effect.sync(() => closeCamera(stream))
			);
			showStream(node, stream);
			video = node;
			lastFrameTime = -1;
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					if (video === node) video = null;
				})
			);
			yield* tick().pipe(Effect.repeat(Schedule.spaced(KIOSK_LOOP_MS)));
		}).pipe(
			Effect.catch((failure) =>
				Effect.sync(() =>
					dispatch({
						_tag: 'failed',
						reason: { kind: 'camera', message: getErrorMessage(failure) }
					})
				)
			)
		)
	);

	const restart = () => {
		if (enrollment._tag === 'failed' && enrollment.reason.kind === 'engine') attempt += 1;
		photo = null;
		dispatch({ _tag: 'restart' });
	};
</script>

{#key attempt}
	<div {@attach loadEngines} class="contents">
		<Stack gap="lg" align="center" class="text-center" data-face-enroll={enrollment._tag}>
			{#if enrollment._tag === 'loading_model' || enrollment._tag === 'positioning' || enrollment._tag === 'scanning'}
				<div class="relative aspect-square w-full max-w-72">
					<svg
						viewBox="0 0 100 100"
						class="pointer-events-none absolute inset-0 size-full"
						aria-hidden="true"
					>
						<circle
							cx="50"
							cy="50"
							r={RING_R}
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							class={warning ? 'text-tone-warning-border' : 'text-border'}
						/>
						{#if progress !== null && progress.filled > 0}
							<circle
								cx="50"
								cy="50"
								r={RING_R}
								fill="none"
								stroke="currentColor"
								stroke-width="2.5"
								stroke-linecap="round"
								pathLength="100"
								stroke-dasharray="100"
								stroke-dashoffset={100 - (100 * progress.filled) / progress.total}
								transform="rotate(-90 50 50)"
								class="text-success transition-[stroke-dashoffset] duration-200 ease-out motion-reduce:transition-none"
							/>
						{/if}
						{#if markers !== null}
							{#if markers.head !== null}
								<circle
									cx={markers.head.x}
									cy={markers.head.y}
									r="1.6"
									class="fill-muted-foreground/60"
								/>
							{/if}
							<circle cx={markers.next.x} cy={markers.next.y} r="3" class="fill-brand" />
						{/if}
					</svg>
					<div
						class="absolute inset-[9%] overflow-hidden rounded-full border-2 bg-foreground transition-colors {warning
							? 'border-tone-warning-border'
							: 'border-transparent'}"
					>
						<video
							{@attach attachCamera}
							playsinline
							autoplay
							muted
							class="size-full -scale-x-100 object-cover"
						></video>
						{#if enrollment._tag === 'loading_model'}
							<div class="absolute inset-0 bg-black/45"></div>
						{/if}
					</div>
				</div>

				<Stack gap="xs" align="center" class="min-h-16 w-full max-w-sm justify-center">
					{#if enrollment._tag === 'loading_model'}
						<ModelStatus
							{ctx}
							status={{ _tag: 'loading', progress: enrollment.progress }}
							onretry={restart}
						/>
					{:else}
						<p
							class="text-sm font-medium text-balance {warning
								? 'text-tone-warning-text'
								: 'text-foreground'}"
							role="status"
							aria-live="polite"
							data-capture-hint={hint ?? ''}
						>
							{guidance}
						</p>
						{#if progress !== null}
							<p class="text-meta tabular-nums">
								{ctx.t('face.ring_progress', { count: progress.filled, total: progress.total })}
							</p>
						{/if}
					{/if}
				</Stack>

				<Cluster justify="end" class="w-full border-t pt-4">
					<Button variant="ghost" class="h-11" onclick={onclose}>{ctx.t('face.cancel')}</Button>
				</Cluster>
			{:else if enrollment._tag === 'saving' || enrollment._tag === 'done'}
				{@const done = enrollment._tag === 'done'}
				<div class="relative">
					<Frame
						ratio="square"
						class="size-40 overflow-hidden rounded-full border-2 {done
							? 'border-success'
							: 'border-border'}"
					>
						<img src={enrollment.photo} alt={record.name} class="size-full object-cover" />
					</Frame>
					<Frame
						as="span"
						ratio="square"
						class="absolute right-1 bottom-1 size-10 rounded-full border-2 border-card {done
							? 'bg-success text-white'
							: 'bg-muted text-muted-foreground'}"
					>
						<Icon
							name={done ? 'lucide:check' : 'lucide:loader-circle'}
							class="size-5 {done ? '' : 'animate-spin'}"
						/>
					</Frame>
				</div>
				<Stack gap="xs" align="center" class="max-w-sm" role="status" aria-live="polite">
					<h2 class="text-heading">{done ? ctx.t('face.done_title') : ctx.t('face.enrolling')}</h2>
					<p class="text-sm font-medium">{record.name}</p>
					{#if enrollment._tag === 'done'}
						<p class="text-sm text-muted-foreground">
							{enrollment.outcome === 'committed'
								? ctx.t('face.saved')
								: ctx.t('face.saved_pending')}
						</p>
					{/if}
				</Stack>
				<Cluster justify="between" gap="sm" class="w-full border-t pt-4">
					<Button variant="ghost" class="h-11" disabled={!done} onclick={restart}>
						<Icon name="lucide:rotate-ccw" class="size-4" />
						{ctx.t('face.recapture')}
					</Button>
					<Button class="h-11" disabled={!done} onclick={onclose}>{ctx.t('face.close')}</Button>
				</Cluster>
			{:else}
				<Frame ratio="square" class="size-14 rounded-full bg-destructive/10 text-destructive">
					<Icon name="lucide:circle-alert" class="size-7" />
				</Frame>
				{#if enrollment.reason.kind === 'engine'}
					<ModelStatus
						{ctx}
						status={{ _tag: 'failed', message: enrollment.reason.message }}
						onretry={restart}
					/>
				{:else}
					<Stack gap="xs" align="center" class="max-w-sm" role="alert">
						<h2 class="text-heading">
							{enrollment.reason.kind === 'camera'
								? ctx.t('kiosk.camera_unavailable')
								: ctx.t('face.save_failed')}
						</h2>
						{#if enrollment.reason.kind === 'camera'}
							<p class="text-sm text-muted-foreground">{ctx.t('kiosk.camera_help')}</p>
						{/if}
						<p class="text-xs break-words text-muted-foreground">{enrollment.reason.message}</p>
					</Stack>
				{/if}
				<Cluster justify="between" gap="sm" class="w-full border-t pt-4">
					{#if enrollment.reason.kind === 'engine'}
						<span></span>
					{:else}
						<Button variant="secondary" class="h-11" onclick={restart}>
							<Icon name="lucide:rotate-ccw" class="size-4" />
							{ctx.t('face.recapture')}
						</Button>
					{/if}
					<Button variant="ghost" class="h-11" onclick={onclose}>{ctx.t('face.cancel')}</Button>
				</Cluster>
			{/if}
		</Stack>
	</div>
{/key}
