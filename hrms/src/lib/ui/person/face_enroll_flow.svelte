<script lang="ts">
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Clock, Effect, Result, Schedule, Schema } from 'effect';
	import type Human from '@vladmandic/human';
	import { Instant, type ActInput, type Id } from '@norbital-ai/fuselage';
	import { file_ref } from '@norbital-ai/fuselage/page';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon, Spinner, Surface } from '@norbital-ai/ui';
	import { Cluster, Columns, Inline, Stack } from '@norbital-ai/ui/layout';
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
	import { ARCFACE_MODEL_ID, KIOSK_LOOP_MS } from '../../../app/attendance/config.js';
	import { buildFaceTemplateBank } from '../../../app/attendance/embed.js';
	import {
		alignFaceFromCanvas,
		closeCamera,
		createAnalyseCanvas,
		drawVideoFrame,
		largestFace,
		missingFaceModels,
		openCamera,
		showStream,
		unpaddedFaceBox,
		warmFaceEngine
	} from '../../../app/attendance/face.js';
	import { kioskVoiceLanguage } from '../../../app/attendance/phrases.js';
	import { readKioskSettings } from '../../../app/attendance/settings.js';
	import { browserNarratorPlatform, createKioskNarrator } from '../../../app/attendance/voice.js';
	import { getErrorMessage } from '../../foundation.js';
	import {
		finishCircularCapture,
		FRONTAL_SHOTS_REQUIRED,
		initialCircularCapture,
		observeCircularFrame,
		PRIMARY_SECTORS,
		PRIMARY_SHOTS_PER_SECTOR,
		SECONDARY_SECTORS,
		SECONDARY_SHOTS_PER_SECTOR,
		startSecondarySweep,
		totalSweepTicks,
		type CaptureBlocker
	} from './guided_capture.js';

	/**
	 * Apple Face ID / Persona-style circular face enrollment for both Self-Service and HR Controller.
	 *
	 * - No consent checkbox.
	 * - Phase 1 locks a crisp neutral frontal anchor (3 frames).
	 * - Phase 2 captures 12 clock-face angles x 2 shots (24 radial ticks) around a circular camera aperture.
	 * - Strict non-progression: if lighting, sharpness, distance, centering, single-face, 3D depth,
	 *   MiniFASNet liveness, speed, or identity coherence fail, zero ticks advance.
	 * - Optional second appearance pass (e.g. without spectacles) builds a multi-template 512-d ArcFace bank.
	 */
	let {
		ctx,
		record,
		onsaved,
		onclose
	}: {
		ctx: PageContext;
		record: {
			readonly id: Id<'employee_profile'>;
			readonly revision: number;
			readonly face_enrollment_status?: unknown;
		};
		onsaved: (previewUrl: string) => void;
		onclose: () => void;
		/** Kept optional for call-site clarity; self-help and HR controller share the same flow. */
		self?: boolean;
	} = $props();

	type AntiSpoofSession = Effect.Success<ReturnType<typeof loadAntiSpoof>>;
	type ArcFaceSession = Effect.Success<ReturnType<typeof loadArcFace>>;

	type EngineState =
		| { readonly _tag: 'warming'; readonly downloadPct: number }
		| { readonly _tag: 'ready' }
		| { readonly _tag: 'missing_models'; readonly models: readonly string[] }
		| { readonly _tag: 'fatal'; readonly message: string };

	type SaveState =
		| { readonly _tag: 'idle' }
		| { readonly _tag: 'saving' }
		| { readonly _tag: 'failed'; readonly message: string }
		| { readonly _tag: 'done' };

	type StepKey = 'position' | 'scan' | 'done';
	const STEPS: readonly StepKey[] = ['position', 'scan', 'done'];

	const NO_FACE_AFTER_MS = 3000;
	const settings = readKioskSettings();
	const narrator = createKioskNarrator(browserNarratorPlatform(), {
		language: kioskVoiceLanguage(ctx.locale),
		enabled: settings.voiceEnabled
	});
	const kinds = ctx.ui.kinds;

	let engineState = $state<EngineState>({ _tag: 'warming', downloadPct: 0 });
	let capture = $state(initialCircularCapture());
	let saveState = $state<SaveState>({ _tag: 'idle' });
	let captureError = $state<string | null>(null);
	let frontalPhotoDataUrl = $state<string | null>(null);

	const blocked = $derived(record.face_enrollment_status === 'SUSPENDED');

	const currentStep = $derived<StepKey>(
		saveState._tag === 'done' ? 'done' : capture.phase === 'framing' ? 'position' : 'scan'
	);

	const handles: {
		videoNode: HTMLVideoElement | null;
		stream: MediaStream | null;
		human: Human | null;
		arcFace: ArcFaceSession | null;
		antiSpoof: AntiSpoofSession | null;
		analyseCanvas: HTMLCanvasElement | null;
		cropCanvas: HTMLCanvasElement | null;
		frontalCanvas: HTMLCanvasElement | null;
		inFlight: boolean;
		absentSince: number;
		absentSpoken: boolean;
		disposed: boolean;
	} = {
		videoNode: null,
		stream: null,
		human: null,
		arcFace: null,
		antiSpoof: null,
		analyseCanvas: null,
		cropCanvas: null,
		frontalCanvas: null,
		inFlight: false,
		absentSince: 0,
		absentSpoken: false,
		disposed: false
	};

	const tickStats = $derived(totalSweepTicks(capture));
	const isSweeping = $derived(
		capture.phase === 'sweeping' || capture.phase === 'secondary_sweeping'
	);
	const ringTicks = $derived.by(() => {
		const isSecondary = capture.phase === 'secondary_sweeping';
		const sectors = isSecondary ? SECONDARY_SECTORS : PRIMARY_SECTORS;
		const perSector = isSecondary ? SECONDARY_SHOTS_PER_SECTOR : PRIMARY_SHOTS_PER_SECTOR;
		const total = sectors * perSector;
		const items: Array<{
			readonly index: number;
			readonly angleDeg: number;
			readonly filled: boolean;
			readonly active: boolean;
		}> = [];
		for (let s = 0; s < sectors; s += 1) {
			const count = capture.sectorCounts[s] ?? 0;
			for (let k = 0; k < perSector; k += 1) {
				const idx = s * perSector + k;
				items.push({
					index: idx,
					angleDeg: (idx / total) * 360,
					filled:
						capture.phase === 'framing'
							? idx < (capture.frontalShots.length / FRONTAL_SHOTS_REQUIRED) * total
							: k < count,
					active: isSweeping && capture.activeSector === s
				});
			}
		}
		return items;
	});

	const blockerMessage = (blocker: CaptureBlocker): string => {
		switch (blocker) {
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
			case 'tilt_more':
				return ctx.t('face.guide_rotate_circle');
			case 'tilt_less':
				return ctx.t('face.blocker_tilt_less');
		}
	};

	const isWarningBlocker = (blocker: CaptureBlocker | null): boolean =>
		blocker !== null && blocker !== 'look_straight' && blocker !== 'tilt_more';

	const guidanceText = $derived.by(() => {
		if (engineState._tag === 'fatal') return engineState.message;
		if (engineState._tag === 'missing_models')
			return ctx.t('face.engine_unavailable', { models: engineState.models.join(', ') });
		if (engineState._tag === 'warming')
			return engineState.downloadPct > 0 && engineState.downloadPct < 100
				? ctx.t('face.downloading_model', { percent: engineState.downloadPct })
				: ctx.t('face.preparing');
		if (capture.blocker !== null) return blockerMessage(capture.blocker);
		if (capture.phase === 'framing') return ctx.t('face.guide_position');
		if (capture.phase === 'sweeping') return ctx.t('face.guide_rotate_circle');
		if (capture.phase === 'secondary_sweeping') return ctx.t('face.guide_rotate_second');
		return ctx.t('face.first_scan_done');
	});

	$effect(() => {
		narrator.setLanguage(kioskVoiceLanguage(ctx.locale));
	});

	const stopCamera = () => {
		closeCamera(handles.stream);
		handles.stream = null;
	};

	const restartCapture = () => {
		capture = initialCircularCapture();
		saveState = { _tag: 'idle' };
		captureError = null;
		frontalPhotoDataUrl = null;
		handles.frontalCanvas = null;
		handles.absentSince = 0;
		handles.absentSpoken = false;
	};

	class EnrollmentFailed extends Schema.TaggedError<EnrollmentFailed>()('EnrollmentFailed', {
		message: Schema.String
	}) {}

	const enrollmentFailed = (cause: unknown) =>
		new EnrollmentFailed({ message: getErrorMessage(cause) });

	const snapshotCanvas = (source: HTMLCanvasElement): HTMLCanvasElement => {
		const copy = document.createElement('canvas');
		copy.width = source.width;
		copy.height = source.height;
		const ctx2d = copy.getContext('2d');
		ctx2d?.drawImage(source, 0, 0);
		return copy;
	};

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
				0.85
			);
		});

	const saveEnrollment = () => {
		if (saveState._tag === 'saving' || blocked) return;
		const photoCanvas = handles.frontalCanvas;
		if (photoCanvas === null || capture.frontalShots.length === 0) return;

		saveState = { _tag: 'saving' };
		const target = { id: record.id, revision: record.revision };
		const frontalShots = capture.frontalShots;
		const sweepShots = capture.sweepShots;
		const secondaryShots = capture.secondaryShots;
		const previewUrl = frontalPhotoDataUrl ?? photoCanvas.toDataURL('image/jpeg', 0.85);

		const runSave = Effect.fnUntraced(function* () {
			const { primary, bank } = buildFaceTemplateBank({
				frontalShots,
				sweepShots,
				secondaryShots,
				model: ARCFACE_MODEL_ID
			});
			if (primary.length === 0 || bank.vectors.length === 0) {
				return yield* Effect.fail(enrollmentFailed('No valid face templates were captured.'));
			}
			const upload = kinds.upload;
			if (upload === undefined)
				return yield* Effect.fail(enrollmentFailed(ctx.t('face.upload_unavailable')));

			const file = yield* canvasToFile(photoCanvas);
			const facePhoto = yield* upload(file, 'employee_profile.face_photo');
			const now = Instant.fromEpochMillis(yield* Clock.currentTimeMillis);
			const payload: ActInput<'employee_profile.update'> = [
				{
					target,
					set: {
						face_embedding: primary,
						face_templates: {
							model: bank.model,
							vectors: bank.vectors.map((v) => ({
								tag: v.tag,
								embedding: [...v.embedding],
								quality: v.quality
							}))
						},
						face_photo: file_ref(facePhoto),
						face_enrolled_at: now,
						face_enrollment_status: 'APPROVED'
					}
				}
			];
			const outcome = yield* ctx.act({ 'employee_profile.update': payload });
			if (handles.disposed) return;
			if (outcome.kind !== 'committed') {
				saveState = { _tag: 'failed', message: ctx.t('kiosk.refused_detail') };
				return;
			}
			stopCamera();
			saveState = { _tag: 'done' };
			narrator.say('enroll_done');
			onsaved(previewUrl);
		});

		fork(
			runSave().pipe(
				Effect.catch((failure) =>
					Effect.sync(() => {
						if (!handles.disposed) {
							saveState = { _tag: 'failed', message: getErrorMessage(failure) };
						}
					})
				)
			)
		);
	};

	const startCapture = Effect.fnUntraced(function* (node: HTMLVideoElement) {
		handles.videoNode = node;
		handles.disposed = false;
		engineState = { _tag: 'warming', downloadPct: 0 };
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

		const loaded = yield* Effect.all(
			{
				human: Effect.acquireRelease(warmFaceEngine(), (engine) =>
					Effect.sync(() => {
						engine.reset();
						handles.human = null;
					})
				),
				arcFace: Effect.result(
					Effect.acquireRelease(
						loadArcFace((ratio) => {
							if (engineState._tag === 'warming') {
								engineState = { _tag: 'warming', downloadPct: Math.round(ratio * 100) };
							}
						}),
						releaseArcFace
					)
				),
				antiSpoof: Effect.result(Effect.acquireRelease(loadAntiSpoof(), releaseAntiSpoof))
			},
			{ concurrency: 'unbounded' }
		);

		handles.human = loaded.human;
		handles.arcFace = Result.isSuccess(loaded.arcFace) ? loaded.arcFace.success : null;
		handles.antiSpoof = Result.isSuccess(loaded.antiSpoof) ? loaded.antiSpoof.success : null;
		handles.analyseCanvas = createAnalyseCanvas();
		handles.cropCanvas = document.createElement('canvas');
		handles.cropCanvas.width = handles.cropCanvas.height = 80;

		const missing = missingFaceModels(loaded.human);
		if (Result.isFailure(loaded.arcFace)) missing.push('ArcFace-R50');
		if (Result.isFailure(loaded.antiSpoof)) missing.push('MiniFASNet');

		engineState =
			missing.length === 0 ? { _tag: 'ready' } : { _tag: 'missing_models', models: missing };
		if (missing.length === 0) narrator.say('enroll_straight');
	});

	const tick = Effect.fnUntraced(function* () {
		if (
			engineState._tag !== 'ready' ||
			capture.phase === 'secondary_prompt' ||
			capture.phase === 'complete' ||
			saveState._tag === 'saving' ||
			saveState._tag === 'done' ||
			handles.human === null ||
			handles.arcFace === null ||
			handles.antiSpoof === null ||
			handles.analyseCanvas === null ||
			handles.cropCanvas === null ||
			handles.videoNode === null ||
			handles.inFlight ||
			!drawVideoFrame(handles.videoNode, handles.analyseCanvas)
		)
			return;

		const human = handles.human;
		const arcFace = handles.arcFace;
		const antiSpoof = handles.antiSpoof;
		const canvas = handles.analyseCanvas;
		const cropCanvas = handles.cropCanvas;
		handles.inFlight = true;

		return yield* Effect.gen(function* () {
			const result = yield* Effect.tryPromise({
				try: () => human.detect(canvas),
				catch: enrollmentFailed
			});
			if (handles.disposed) return;

			const nowMs = yield* Clock.currentTimeMillis;
			const detected = result.face ?? [];
			const face = largestFace(detected);

			if (face === undefined || face.box === undefined || face.mesh === undefined) {
				if (handles.absentSince === 0) handles.absentSince = nowMs;
				else if (!handles.absentSpoken && nowMs - handles.absentSince >= NO_FACE_AFTER_MS) {
					handles.absentSpoken = true;
					narrator.say('enroll_no_face');
				}
				const step = observeCircularFrame(capture, { ok: false, reason: 'no_face' }, nowMs);
				capture = step.state;
				return;
			}
			handles.absentSince = 0;
			handles.absentSpoken = false;

			const aligned = alignFaceFromCanvas(canvas, face.mesh);
			if (aligned === null) {
				capture = observeCircularFrame(
					capture,
					{ ok: false, reason: 'low_confidence' },
					nowMs
				).state;
				return;
			}

			const unpaddedBox = unpaddedFaceBox(face.box);
			const rollDeg = ((face.rotation?.angle.roll ?? 0) * 180) / Math.PI;
			const quality = assessFaceQuality({
				faceCount: detected.length,
				score: face.score,
				box: unpaddedBox,
				imageWidth: canvas.width,
				imageHeight: canvas.height,
				fivePoints: aligned.fivePoints,
				mesh: face.mesh,
				rollDeg,
				rawRgba112: aligned.rawRgba112,
				angled: capture.phase !== 'framing'
			});
			if (!quality.ok) {
				capture = observeCircularFrame(capture, { ok: false, reason: quality.reason }, nowMs).state;
				return;
			}

			const liveScore = yield* scoreAntiSpoof(antiSpoof, canvas, unpaddedBox, cropCanvas);
			if (handles.disposed) return;

			const embedding = yield* extractArcFaceEmbedding(arcFace, aligned.rawRgba112);
			if (handles.disposed) return;

			const angle = face.rotation?.angle;
			if (angle === undefined) {
				capture = observeCircularFrame(
					capture,
					{ ok: false, reason: 'low_confidence' },
					nowMs
				).state;
				return;
			}

			const step = observeCircularFrame(
				capture,
				{
					ok: true,
					yawRad: angle.yaw,
					pitchRad: angle.pitch,
					qualityScore: quality.qualityScore,
					liveScore,
					embedding
				},
				nowMs
			);
			capture = step.state;
			captureError = null;

			if (step.captured?.kind === 'frontal' && step.captured.isBestFrontal) {
				const snap = snapshotCanvas(canvas);
				handles.frontalCanvas = snap;
				frontalPhotoDataUrl = snap.toDataURL('image/jpeg', 0.85);
			}
			if (step.phaseChanged && step.state.phase === 'complete') {
				saveEnrollment();
			}
		}).pipe(
			Effect.catch((failure) =>
				Effect.sync(() => {
					if (!handles.disposed) captureError = getErrorMessage(failure);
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
</script>

<Stack gap="lg" data-face-enroll-step={currentStep} data-face-enroll-phase={capture.phase}>
	<Columns as="ol" count={3} gap="sm" collapse="none" aria-label={ctx.t('face.progress')}>
		{#each STEPS as name, index (name)}
			<li
				class="border-t-2 pt-2 text-meta {index <= STEPS.indexOf(currentStep)
					? 'border-primary text-foreground'
					: 'border-border'}"
			>
				{ctx.t(`face.step_${name}`)}
			</li>
		{/each}
	</Columns>

	<!-- Circular Apple Face ID / Persona-style viewport; stays mounted until saved so stream persists. -->
	<Stack
		hidden={capture.phase === 'secondary_prompt' || saveState._tag === 'done'}
		gap="md"
		align="center"
	>
		<div class="relative flex size-72 items-center justify-center sm:size-80">
			<!-- Radial 24-tick (or 8-tick) progress ring around the circular aperture -->
			<svg
				viewBox="0 0 280 280"
				class="pointer-events-none absolute inset-0 size-full"
				aria-hidden="true"
			>
				{#each ringTicks as tick (tick.index)}
					<line
						x1="140"
						y1={tick.filled ? '8' : '12'}
						x2="140"
						y2="26"
						stroke-width={tick.filled ? '4' : '3'}
						stroke-linecap="round"
						transform="rotate({tick.angleDeg} 140 140)"
						class={tick.filled
							? 'text-success transition-all duration-150'
							: isWarningBlocker(capture.blocker)
								? 'text-tone-warning-text/60'
								: tick.active
									? 'text-brand'
									: 'text-border'}
						stroke="currentColor"
					/>
				{/each}
			</svg>

			<!-- Circular camera aperture -->
			<div
				class="relative size-56 overflow-hidden rounded-full border-2 bg-foreground shadow-sm transition-colors sm:size-64 {isWarningBlocker(
					capture.blocker
				)
					? 'border-tone-warning-border'
					: capture.phase === 'framing'
						? 'border-primary/60'
						: 'border-success/60'}"
			>
				<video
					{@attach attachVideo}
					playsinline
					autoplay
					muted
					class="size-full -scale-x-100 object-cover"
				></video>

				{#if engineState._tag === 'warming'}
					<div class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55">
						<Spinner class="size-8 text-white" label={ctx.t('face.preparing')} />
						{#if engineState.downloadPct > 0 && engineState.downloadPct < 100}
							<span class="font-mono text-xs text-white/90">{engineState.downloadPct}%</span>
						{/if}
					</div>
				{/if}
			</div>
		</div>

		<Stack gap="xs" align="center" class="max-w-sm text-center">
			<p
				class="rounded-full px-4 py-1.5 text-sm font-medium {isWarningBlocker(capture.blocker)
					? 'bg-tone-warning-bg text-tone-warning-text'
					: 'bg-muted text-foreground'}"
				role="status"
				aria-live="polite"
				data-capture-blocker={capture.blocker ?? ''}
			>
				{guidanceText}
			</p>
			{#if engineState._tag === 'ready'}
				<p class="text-meta tabular-nums">
					{#if capture.phase === 'framing'}
						{ctx.t('face.anchor_progress', {
							count: capture.frontalShots.length,
							total: FRONTAL_SHOTS_REQUIRED
						})}
					{:else}
						{ctx.t('face.ring_progress', {
							count: tickStats.filled,
							total: tickStats.total
						})}
					{/if}
				</p>
			{/if}
		</Stack>

		{#if captureError !== null}
			<p role="alert" class="text-sm text-destructive">{captureError}</p>
		{/if}
		{#if blocked}
			<p role="note" class="text-sm text-warning-foreground">{ctx.t('face.status_suspended')}</p>
		{/if}

		<Cluster justify="between" gap="sm" class="w-full border-t pt-4">
			<Button variant="ghost" onclick={restartCapture} disabled={saveState._tag === 'saving'}>
				<Icon name="lucide:rotate-ccw" class="size-4" />
				{ctx.t('face.recapture')}
			</Button>
			<Button variant="ghost" onclick={onclose} disabled={saveState._tag === 'saving'}>
				{ctx.t('face.cancel')}
			</Button>
		</Cluster>
	</Stack>

	<!-- Phase 3: First Scan Complete — Optional Glasses-Off / Second Appearance or Save Now (NO consent checkbox) -->
	{#if capture.phase === 'secondary_prompt' && saveState._tag !== 'done'}
		<Stack gap="md" align="center" class="py-2 text-center">
			{#if frontalPhotoDataUrl !== null}
				<img
					src={frontalPhotoDataUrl}
					alt={ctx.t('face.step_position')}
					class="size-28 -scale-x-100 rounded-full border-2 border-success object-cover"
				/>
			{/if}
			<Stack gap="xs" align="center" class="max-w-md">
				<h2 class="text-heading">{ctx.t('face.first_scan_done')}</h2>
				<p class="text-sm text-muted-foreground">{ctx.t('face.second_scan_hint')}</p>
			</Stack>

			{#if saveState._tag === 'failed'}
				<p role="alert" class="text-sm text-destructive">{saveState.message}</p>
			{/if}

			<Surface tone="subtle" padding="sm" radius="control" class="w-full">
				<Cluster justify="between" gap="sm">
					<Button
						variant="secondary"
						disabled={saveState._tag === 'saving' || blocked}
						onclick={() => {
							capture = startSecondarySweep(capture);
						}}
					>
						<Icon name="lucide:glasses" class="size-4" />
						{ctx.t('face.add_second_scan')}
					</Button>
					<Button
						disabled={saveState._tag === 'saving' || blocked}
						onclick={() => {
							capture = finishCircularCapture(capture);
							saveEnrollment();
						}}
					>
						{#if saveState._tag === 'saving'}
							<Icon name="lucide:loader-circle" class="size-4 animate-spin" />
							{ctx.t('face.enrolling')}
						{:else}
							<Icon name="lucide:check" class="size-4" />
							{ctx.t('face.finish_and_save')}
						{/if}
					</Button>
				</Cluster>
			</Surface>

			<Cluster justify="between" gap="sm" class="w-full border-t pt-4">
				<Button variant="ghost" onclick={restartCapture} disabled={saveState._tag === 'saving'}>
					<Icon name="lucide:rotate-ccw" class="size-4" />
					{ctx.t('face.recapture')}
				</Button>
				<Button variant="ghost" onclick={onclose} disabled={saveState._tag === 'saving'}>
					{ctx.t('face.cancel')}
				</Button>
			</Cluster>
		</Stack>
	{/if}

	<!-- Done -->
	{#if saveState._tag === 'done'}
		<Stack gap="md">
			<Inline
				align="start"
				gap="sm"
				class="rounded-lg bg-success/10 p-4 text-success"
				role="status"
			>
				<Icon name="lucide:circle-check" class="mt-0.5 size-5 shrink-0" />
				<p class="text-sm font-medium">{ctx.t('face.saved')}</p>
			</Inline>
			<Inline justify="end" class="border-t pt-4">
				<Button onclick={onclose}>{ctx.t('face.close')}</Button>
			</Inline>
		</Stack>
	{/if}
</Stack>
