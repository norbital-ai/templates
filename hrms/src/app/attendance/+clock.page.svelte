<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { createKioskSession } from './kiosk_session.svelte.js';
	import { Clock, Data, DateTime, Effect, Match, Result } from 'effect';
	import { create_switch, watch } from '@norbital-ai/ui/behaviors';
	/**
	 * The attendance kiosk:
	 * 1. Setup gate (when no valid `?entity=<id>` URL param is locked) configures entity, voice, and
	 *    manual entry options and persists them directly into the URL for tablet/MDM deployment.
	 * 2. Landing spot displays the company's HRMS header + logo, Norbius centerpiece, live clock,
	 *    explicit "Record Attendance" button (no background scanning), and "Powered by Norbital" footer.
	 * 3. Active capture opens the camera on demand, collects multi-frame live ArcFace ResNet-50 probes,
	 *    matches against APPROVED multi-template galleries with impostor margin checks, verifies today's
	 *    roster entry or shift pattern (plus overnight clock-out, holidays, and full-day leave), and
	 *    records attendance or explains why the employee is not scheduled to work today.
	 */
	import type Human from '@vladmandic/human';
	import type { Id } from '@norbital-ai/fuselage';
	import { Button, Checkbox, Icon, Input, Spinner, Surface } from '@norbital-ai/ui';
	import { NorbiusStrip } from '@norbital-ai/ui/brand';
	import norbitalLogo from '@norbital-ai/ui/assets/logo.svg';
	import {
		Bound,
		Center,
		Cluster,
		Cover,
		Frame,
		Inline,
		Scroll,
		Stack
	} from '@norbital-ai/ui/layout';
	import ManualTab from './manual.svelte';
	import {
		punchTime,
		punchWork,
		rangeCovers,
		type BlockedPunch,
		type CommittedPunch,
		type PunchResult
	} from './punch.js';
	import { assessFaceQuality, type QualityFailureReason } from './align.js';
	import { extractArcFaceEmbedding, type loadArcFace } from './arcface.js';
	import {
		alignFaceFromCanvas,
		createAnalyseCanvas,
		drawVideoFrame,
		FaceUnavailable,
		missingFaceModels,
		showStream,
		unpaddedFaceBox
	} from './face.js';
	import { ARCFACE_MODEL_ID, KIOSK_IMPOSTOR_MARGIN, KIOSK_MATCH_MIN_SIMILARITY } from './config.js';
	import { matchFaceGallery } from './embed.js';
	import {
		buildKioskUrl,
		parseKioskUrlParams,
		readKioskSettings,
		syncKioskUrl,
		writeKioskSettings
	} from './settings.js';
	import { browserNarratorPlatform, createKioskNarrator } from './voice.js';
	import { kioskVoiceLanguage, type KioskPhraseKey } from './phrases.js';
	import { type loadAntiSpoof, scoreAntiSpoof } from './anti_spoof.js';
	import {
		fusedKioskProbe,
		kioskHoldProgress,
		kioskHoldReady,
		observeKioskHold,
		type KioskHold
	} from './hold.js';
	import { getErrorMessage } from '../../lib/foundation.js';

	let { ctx }: { ctx: PageContext } = $props();

	type Screen = 'setup' | 'landing' | 'capture' | 'manual';

	type EngineState = Data.TaggedEnum<{
		warming: { readonly downloadPct: number };
		ready: {};
		unavailable: { readonly models: readonly string[] };
		failed: { readonly message: string };
	}>;
	const EngineState = Data.taggedEnum<EngineState>();

	type CaptureHint = QualityFailureReason | 'live_face_required' | 'move_slightly';

	type Candidate = Readonly<{
		employeeName: string;
		employmentId: Id<'employment'>;
		employeeNumber: string;
		companyId: Id<'entity'>;
	}>;

	type StatusTone = 'neutral' | 'success' | 'warning' | 'error';
	type KioskStatus = Readonly<{
		tone: StatusTone;
		icon: string;
		title: string;
		detail: string;
	}>;

	type CapturePhase = Data.TaggedEnum<{
		opening_camera: {};
		scanning: { readonly hold: KioskHold | null; readonly hint: CaptureHint | null };
		matching: {};
		working: { readonly candidate: Candidate };
		done: { readonly candidate: Candidate; readonly punch: CommittedPunch };
		blocked: { readonly candidate: Candidate; readonly punch: BlockedPunch };
		unknown: { readonly ambiguous: boolean };
		rejected: { readonly candidate: Candidate | null; readonly notice: KioskStatus };
		camera_error: { readonly message: string };
	}>;
	const CapturePhase = Data.taggedEnum<CapturePhase>();

	type MatchResult =
		| { readonly status: 'unknown'; readonly ambiguous: boolean }
		| {
				readonly status: 'unenrolled';
				readonly employee: { readonly id: Id<'employee_profile'>; readonly name: string };
		  }
		| {
				readonly status: 'match';
				readonly employee: { readonly id: Id<'employee_profile'>; readonly name: string };
				readonly employment: {
					readonly id: Id<'employment'>;
					readonly employee_number: string;
					readonly entity_id: Id<'entity'>;
				};
		  };

	const storedSettings = readKioskSettings();
	const urlParams = parseKioskUrlParams(
		typeof window === 'undefined' ? '' : window.location.search
	);

	let lockedEntityId = $state<string | null>(urlParams.entityId);
	let setupEntityId = $state<string | null>(urlParams.entityId ?? storedSettings.entityId);
	let setupSearch = $state('');
	let voiceEnabled = $state(urlParams.voiceEnabled ?? storedSettings.voiceEnabled);
	let manualEnabled = $state(urlParams.manualEnabled ?? storedSettings.manualEnabled);
	let screen = $state<Screen>(urlParams.entityId !== null ? 'landing' : 'setup');
	let engine = $state<EngineState>(EngineState.warming({ downloadPct: 0 }));
	let capturePhase = $state<CapturePhase>(CapturePhase.opening_camera());
	let manualWorking = $state(false);
	let now = $state(new Date());

	const RING_CIRCUMFERENCE = 2 * Math.PI * 130;

	const handles: {
		videoNode: HTMLVideoElement | null;
		stream: MediaStream | null;
		human: Human | null;
		arcFace: Effect.Success<ReturnType<typeof loadArcFace>> | null;
		antiSpoof: Effect.Success<ReturnType<typeof loadAntiSpoof>> | null;
		analyseCanvas: HTMLCanvasElement | null;
		cropCanvas: HTMLCanvasElement | null;
		inFlight: boolean;
		lastFrameTime: number;
		scanSession: object;
		disposed: boolean;
	} = {
		videoNode: null,
		stream: null,
		human: null,
		arcFace: null,
		antiSpoof: null,
		analyseCanvas: null,
		cropCanvas: null,
		inFlight: false,
		lastFrameTime: -1,
		scanSession: {},
		disposed: false
	};

	const narrator = createKioskNarrator(browserNarratorPlatform(), {
		language: kioskVoiceLanguage(ctx.locale),
		enabled: voiceEnabled
	});

	watch(
		() => ctx.locale,
		(locale) => narrator.setLanguage(kioskVoiceLanguage(locale))
	);

	const STATUS_TONE_CLASSES: Readonly<Record<StatusTone, string>> = {
		neutral: 'border-border bg-card text-foreground',
		success: 'border-success/30 bg-success/10 text-success',
		warning: 'border-tone-warning-border bg-tone-warning-bg text-tone-warning-text',
		error: 'border-destructive/30 bg-destructive/10 text-destructive'
	};

	const companies = $derived.by(() =>
		ctx.query({
			entity: { output: 'kiosk', fields: ['name'], order_by: { name: 'asc' }, limit: 200 }
		})
	);
	const entityRows = $derived(companies?.current?.entity.rows ?? []);
	const filteredEntities = $derived.by(() => {
		const term = setupSearch.trim().toLowerCase();
		if (term === '') return entityRows;
		return entityRows.filter((row) => row.name.toLowerCase().includes(term));
	});
	const companyById = $derived(
		new Map<string, string>(entityRows.map((company) => [company.id, company.name]))
	);
	const lockedEntityRow = $derived(
		lockedEntityId === null ? null : (entityRows.find((e) => e.id === lockedEntityId) ?? null)
	);
	const companyId = $derived<Id<'entity'> | null>(lockedEntityRow?.id ?? null);

	// If the URL carried an entity id that does not exist once loaded, return to setup gate cleanly.
	$effect(() => {
		if (
			lockedEntityId !== null &&
			!companies?.loading &&
			companies?.current !== undefined &&
			lockedEntityRow === null
		) {
			lockedEntityId = null;
			screen = 'setup';
		}
	});

	const companyDisplayName = $derived(
		lockedEntityRow?.name ?? ctx.org?.name ?? ctx.t('kiosk.organization_fallback')
	);
	const companyLogoUrl = $derived(ctx.org?.logo ?? null);
	const companyInitials = $derived(
		companyDisplayName
			.split(/\s+/)
			.filter((w) => w.length > 0)
			.slice(0, 2)
			.map((word) => word[0] ?? '')
			.join('')
			.toUpperCase() || 'HR'
	);

	const setupUrlPreview = $derived(
		buildKioskUrl(typeof window === 'undefined' ? '/attendance/clock' : window.location.href, {
			entityId: setupEntityId,
			voiceEnabled,
			manualEnabled
		})
	);

	const currentTime = $derived(
		new Intl.DateTimeFormat(ctx.locale, { hour: '2-digit', minute: '2-digit' }).format(now)
	);
	const currentDate = $derived(
		new Intl.DateTimeFormat(ctx.locale, {
			weekday: 'long',
			day: 'numeric',
			month: 'long'
		}).format(now)
	);

	const captureProgress = $derived(
		capturePhase._tag === 'scanning' ? kioskHoldProgress(capturePhase.hold) : 0
	);

	const hintText = (hint: CaptureHint): string => {
		switch (hint) {
			case 'no_face':
				return ctx.t('kiosk.no_face');
			case 'multiple_faces':
				return ctx.t('face.blocker_multiple_faces');
			case 'too_far':
				return ctx.t('kiosk.move_closer');
			case 'too_close':
				return ctx.t('face.blocker_too_close');
			case 'off_center':
			case 'low_confidence':
				return ctx.t('face.blocker_center');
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
				return ctx.t('kiosk.live_face_required');
			case 'move_slightly':
				return ctx.t('kiosk.move_slightly');
		}
	};

	const notScheduledDetail = (punch: Extract<BlockedPunch, { reason: 'notScheduled' }>): string => {
		switch (punch.scheduleReason) {
			case 'rest_or_off_day':
				return punch.detail
					? ctx.t('kiosk.not_scheduled_rest_named', { shift: punch.detail })
					: ctx.t('kiosk.not_scheduled_rest');
			case 'public_holiday':
				return punch.detail
					? ctx.t('kiosk.not_scheduled_holiday_named', { name: punch.detail })
					: ctx.t('kiosk.not_scheduled_holiday');
			case 'on_leave':
				return ctx.t('kiosk.not_scheduled_leave');
			case 'no_schedule':
				return ctx.t('kiosk.not_scheduled_detail');
		}
	};

	const blockedStatus = (punch: BlockedPunch): KioskStatus => {
		if (punch.reason === 'notScheduled')
			return {
				tone: 'warning',
				icon: 'lucide:calendar-off',
				title: ctx.t('kiosk.not_scheduled_title'),
				detail: notScheduledDetail(punch)
			};
		if (punch.reason === 'pendingApproval')
			return {
				tone: 'warning',
				icon: 'lucide:clock',
				title: ctx.t('offboarding.pending'),
				detail: ctx.t('kiosk.pending_approval_detail')
			};
		if (punch.reason === 'cooldown')
			return {
				tone: 'warning',
				icon: 'lucide:timer-reset',
				title: ctx.t('kiosk.too_soon'),
				detail: ctx.t('kiosk.too_soon_detail', {
					seconds: Math.ceil(punch.retryAfterMs / 1000)
				})
			};
		return {
			tone: 'error',
			icon: 'lucide:circle-x',
			title: ctx.t('kiosk.refused'),
			detail: ctx.t('kiosk.refused_detail')
		};
	};

	const captureStatus = $derived.by((): KioskStatus =>
		Match.value(capturePhase).pipe(
			Match.tagsExhaustive({
				opening_camera: (): KioskStatus => ({
					tone: 'neutral',
					icon: 'lucide:loader-circle',
					title: ctx.t('kiosk.opening_camera'),
					detail: ctx.t('kiosk.waiting_for_face_hint')
				}),
				scanning: ({ hint, hold }): KioskStatus =>
					hint !== null
						? {
								tone: 'warning',
								icon: hint === 'live_face_required' ? 'lucide:shield-alert' : 'lucide:scan-face',
								title: hintText(hint),
								detail: ctx.t('kiosk.waiting_for_face_hint')
							}
						: {
								tone: 'neutral',
								icon: 'lucide:scan-face',
								title:
									hold !== null && hold.samples.length > 0
										? ctx.t('kiosk.reading_face')
										: ctx.t('kiosk.ready'),
								detail: ctx.t('kiosk.hold_steady_capture')
							},
				matching: (): KioskStatus => ({
					tone: 'neutral',
					icon: 'lucide:loader-circle',
					title: ctx.t('kiosk.reading_face'),
					detail: ctx.t('kiosk.recording_detail')
				}),
				working: ({ candidate }): KioskStatus => ({
					tone: 'neutral',
					icon: 'lucide:loader-circle',
					title: ctx.t('kiosk.identity_confirmed', { name: candidate.employeeName }),
					detail: ctx.t('kiosk.checking_schedule')
				}),
				done: ({ candidate, punch }): KioskStatus => ({
					tone: 'success',
					icon: 'lucide:circle-check',
					title: punch.status === 'out' ? ctx.t('kiosk.recorded_out') : ctx.t('kiosk.recorded_in'),
					detail: ctx.t('kiosk.recorded_detail', {
						name: candidate.employeeName,
						time: punchTime(ctx.locale, punch.time)
					})
				}),
				blocked: ({ punch }) => blockedStatus(punch),
				unknown: ({ ambiguous }): KioskStatus => ({
					tone: 'warning',
					icon: 'lucide:user-round-question',
					title: ctx.t('kiosk.unknown_person'),
					detail: ambiguous ? ctx.t('kiosk.ambiguous_hint') : ctx.t('kiosk.unknown_hint')
				}),
				rejected: ({ notice }) => notice,
				camera_error: ({ message }): KioskStatus => ({
					tone: 'error',
					icon: 'lucide:camera-off',
					title: ctx.t('kiosk.camera_unavailable'),
					detail: message || ctx.t('kiosk.camera_help')
				})
			})
		)
	);

	const attachVideo = (node: HTMLVideoElement) => {
		handles.videoNode = node;
		if (handles.stream !== null) showStream(node, handles.stream);
		return () => {
			if (handles.videoNode === node) handles.videoNode = null;
		};
	};

	const returnToLanding = () => {
		session.cancelReset();
		session.stopScan();
		handles.scanSession = {};
		handles.inFlight = false;
		narrator.stop();
		screen = 'landing';
	};

	const scheduleReturnToLanding = (delayMs = 2000) => {
		session.resumeAfter(delayMs, returnToLanding);
	};

	const launchKiosk = () => {
		if (setupEntityId === null || !companyById.has(setupEntityId)) return;
		lockedEntityId = setupEntityId;
		const nextConfig = { entityId: setupEntityId, voiceEnabled, manualEnabled };
		writeKioskSettings(nextConfig);
		syncKioskUrl(nextConfig);
		narrator.setEnabled(voiceEnabled);
		screen = 'landing';
	};

	const openSetup = () => {
		session.cancelReset();
		session.stopScan();
		narrator.stop();
		setupEntityId = lockedEntityId ?? setupEntityId;
		screen = 'setup';
	};

	const startAttendanceCapture = () => {
		if (companyId === null || engine._tag !== 'ready') return;
		handles.scanSession = {};
		handles.inFlight = false;
		handles.lastFrameTime = -1;
		capturePhase = CapturePhase.opening_camera();
		screen = 'capture';
		session.startScan();
	};

	const retryCapture = () => {
		if (companyId === null) return;
		session.cancelReset();
		handles.scanSession = {};
		handles.inFlight = false;
		handles.lastFrameTime = -1;
		capturePhase = CapturePhase.scanning({ hold: null, hint: null });
		if (handles.stream === null) {
			capturePhase = CapturePhase.opening_camera();
			session.startScan();
		}
	};

	const openManual = () => {
		session.cancelReset();
		session.stopScan();
		narrator.stop();
		screen = 'manual';
	};

	const toggleVoice = () => {
		voiceEnabled = !voiceEnabled;
		writeKioskSettings({ voiceEnabled });
		if (lockedEntityId !== null) {
			syncKioskUrl({ entityId: lockedEntityId, voiceEnabled, manualEnabled });
		}
		narrator.setEnabled(voiceEnabled);
	};

	const rejectCapture = (
		notice: KioskStatus,
		phrase: KioskPhraseKey | null,
		candidate: Candidate | null = null
	) => {
		capturePhase = CapturePhase.rejected({ candidate, notice });
		if (phrase !== null) narrator.say(phrase);
		scheduleReturnToLanding();
	};

	const matchFace = Effect.fnUntraced(function* (
		requestedCompanyId: Id<'entity'>,
		probe: readonly number[]
	) {
		const { employee_profile: holders } = yield* ctx.query({
			employee_profile: {
				output: 'kiosk',
				where: { face_enrollment_status: { eq: 'APPROVED' } },
				fields: ['name', 'face_embedding', 'face_templates'],
				limit: 1000
			}
		});
		const verdict = matchFaceGallery(probe, holders.rows, {
			minSimilarity: KIOSK_MATCH_MIN_SIMILARITY,
			minMargin: KIOSK_IMPOSTOR_MARGIN,
			model: ARCFACE_MODEL_ID
		});
		if (verdict._tag !== 'match') {
			return {
				status: 'unknown',
				ambiguous: verdict._tag === 'ambiguous'
			} satisfies MatchResult;
		}
		const matchedEmployee = { id: verdict.id, name: verdict.name };
		const { employment: stints } = yield* ctx.query({
			employment: {
				output: 'kiosk',
				where: {
					employee_id: { eq: matchedEmployee.id },
					entity_id: { eq: requestedCompanyId }
				},
				fields: ['employee_number', 'entity_id', 'effective_range'],
				limit: 100
			}
		});
		const day = DateTime.formatIsoDate(
			DateTime.makeZonedUnsafe(yield* Clock.currentTimeMillis, {
				timeZone: DateTime.zoneMakeLocal()
			})
		);
		const active = stints.rows.find((row) => rangeCovers(row.effective_range, day));
		if (active == null)
			return { status: 'unenrolled', employee: matchedEmployee } satisfies MatchResult;
		return {
			status: 'match',
			employee: matchedEmployee,
			employment: {
				id: active.id,
				employee_number: active.employee_number,
				entity_id: active.entity_id
			}
		} satisfies MatchResult;
	});

	const acceptPunch = (candidate: Candidate, result: PunchResult) => {
		if (result.status === 'blocked') {
			capturePhase = CapturePhase.blocked({ candidate, punch: result });
			if (result.reason === 'cooldown') narrator.say('too_soon');
			else if (result.reason !== 'pendingApproval') narrator.say('refused');
			scheduleReturnToLanding(2000);
			return;
		}
		capturePhase = CapturePhase.done({ candidate, punch: result });
		narrator.say(result.status === 'out' ? 'checked_out' : 'checked_in');
		scheduleReturnToLanding(2000);
	};

	const scanAttendanceFrame = Effect.fnUntraced(function* () {
		const activeCompanyId = companyId;
		if (
			screen !== 'capture' ||
			activeCompanyId === null ||
			capturePhase._tag !== 'scanning' ||
			handles.human === null ||
			handles.arcFace === null ||
			handles.antiSpoof === null ||
			handles.analyseCanvas === null ||
			handles.cropCanvas === null ||
			handles.videoNode === null ||
			handles.inFlight ||
			handles.videoNode.currentTime === handles.lastFrameTime ||
			!drawVideoFrame(handles.videoNode, handles.analyseCanvas)
		)
			return;

		handles.lastFrameTime = handles.videoNode.currentTime;
		handles.inFlight = true;
		const activeSession = handles.scanSession;
		const human = handles.human;
		const arcFace = handles.arcFace;
		const antiSpoof = handles.antiSpoof;
		const analyseCanvas = handles.analyseCanvas;
		const cropCanvas = handles.cropCanvas;

		return yield* Effect.gen(function* () {
			const result = yield* Effect.tryPromise({
				try: (signal) =>
					human.detect(analyseCanvas).then((res) => {
						if (signal.aborted) human.reset();
						return res;
					}),
				catch: (cause) => new FaceUnavailable({ message: getErrorMessage(cause) })
			});
			if (
				handles.disposed ||
				activeSession !== handles.scanSession ||
				capturePhase._tag !== 'scanning'
			)
				return;

			const eligible = result.face.map((f) => ({ ...f, unpaddedBox: unpaddedFaceBox(f.box) }));

			if (eligible.length === 0) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: 'no_face' });
				return;
			}
			if (eligible.length > 1) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: 'multiple_faces' });
				return;
			}
			const face = eligible[0];
			if (face === undefined || face.mesh === undefined) return;

			const aligned = alignFaceFromCanvas(analyseCanvas, face.mesh);
			if (aligned === null) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: 'low_confidence' });
				return;
			}

			const rollDeg = ((face.rotation?.angle.roll ?? 0) * 180) / Math.PI;
			const quality = assessFaceQuality({
				faceCount: eligible.length,
				score: face.score,
				box: face.unpaddedBox,
				imageWidth: analyseCanvas.width,
				imageHeight: analyseCanvas.height,
				fivePoints: aligned.fivePoints,
				mesh: face.mesh,
				rollDeg,
				rawRgba112: aligned.rawRgba112
			});
			if (!quality.ok) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: quality.reason });
				return;
			}

			const liveScore = yield* scoreAntiSpoof(
				antiSpoof,
				analyseCanvas,
				face.unpaddedBox,
				cropCanvas
			);
			if (
				handles.disposed ||
				activeSession !== handles.scanSession ||
				capturePhase._tag !== 'scanning'
			)
				return;

			const embedding = yield* extractArcFaceEmbedding(arcFace, aligned.rawRgba112);
			if (
				handles.disposed ||
				activeSession !== handles.scanSession ||
				capturePhase._tag !== 'scanning'
			)
				return;

			const nowMs = yield* Clock.currentTimeMillis;
			const yawDeg = ((face.rotation?.angle.yaw ?? 0) * 180) / Math.PI;
			const pitchDeg = ((face.rotation?.angle.pitch ?? 0) * 180) / Math.PI;
			const nextHold = observeKioskHold(
				capturePhase.hold,
				{ embedding, quality: quality.qualityScore, liveScore, yawDeg, pitchDeg },
				nowMs
			);
			if (nextHold === null) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: 'live_face_required' });
				return;
			}
			if (!kioskHoldReady(nextHold)) {
				capturePhase = CapturePhase.scanning({
					hold: nextHold,
					hint: nextHold.needsMicroMotion ? 'move_slightly' : null
				});
				return;
			}

			// Multi-frame live probe complete -> identify and verify schedule.
			capturePhase = CapturePhase.matching();
			const probe = fusedKioskProbe(nextHold);
			const matched = yield* matchFace(activeCompanyId, probe);
			if (handles.disposed || activeSession !== handles.scanSession) return;

			if (matched.status === 'unknown') {
				capturePhase = CapturePhase.unknown({ ambiguous: matched.ambiguous });
				narrator.say('identity_unknown');
				scheduleReturnToLanding(2000);
				return;
			}
			if (matched.status === 'unenrolled') {
				rejectCapture(
					{
						tone: 'warning',
						icon: 'lucide:badge-alert',
						title: matched.employee.name,
						detail: ctx.t('kiosk.no_active_contract_in_entity')
					},
					'no_active_employment'
				);
				return;
			}

			const candidate: Candidate = {
				employeeName: matched.employee.name,
				employmentId: matched.employment.id,
				employeeNumber: matched.employment.employee_number,
				companyId: matched.employment.entity_id
			};
			capturePhase = CapturePhase.working({ candidate });
			const punch = yield* punchWork(ctx, candidate.employmentId, 'FACE');
			if (handles.disposed || activeSession !== handles.scanSession) return;
			acceptPunch(candidate, punch);
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					if (handles.disposed || activeSession !== handles.scanSession) return;
					rejectCapture(
						{
							tone: 'error',
							icon: 'lucide:triangle-alert',
							title: ctx.t('kiosk.read_failed'),
							detail: getErrorMessage(error)
						},
						'try_again'
					);
				})
			),
			Effect.ensuring(
				Effect.sync(() => {
					if (human === handles.human) handles.inFlight = false;
				})
			)
		);
	});

	let sessionId = $state(0);
	const reboot = () => {
		sessionId += 1;
	};

	const session = createKioskSession({
		boot: () => {
			handles.disposed = false;
			handles.scanSession = {};
			handles.inFlight = false;
			handles.lastFrameTime = -1;
			handles.stream = null;
			handles.human = null;
			handles.arcFace = null;
			handles.antiSpoof = null;
			engine = EngineState.warming({ downloadPct: 0 });
		},
		progress: (downloadPct) => {
			if (engine._tag === 'warming') engine = EngineState.warming({ downloadPct });
		},
		enginesReady: (human, arcFace, spoof) => {
			handles.human = human;
			handles.arcFace = Result.isSuccess(arcFace) ? arcFace.success : null;
			handles.antiSpoof = Result.isSuccess(spoof) ? spoof.success : null;
			handles.analyseCanvas = createAnalyseCanvas();
			handles.cropCanvas = document.createElement('canvas');
			handles.cropCanvas.width = handles.cropCanvas.height = 80;
			const missing = missingFaceModels(human);
			if (Result.isFailure(arcFace)) missing.push('ArcFace-R50');
			if (Result.isFailure(spoof)) missing.push('MiniFASNet');
			engine =
				missing.length > 0 ? EngineState.unavailable({ models: missing }) : EngineState.ready();
			if (engine._tag === 'unavailable') narrator.say('engine_unavailable');
		},
		enginesFailed: (failure) => {
			engine = EngineState.failed({ message: getErrorMessage(failure) });
		},
		cameraReady: (stream) => {
			handles.stream = stream;
			if (handles.videoNode !== null) showStream(handles.videoNode, stream);
			if (screen === 'capture') {
				capturePhase = CapturePhase.scanning({ hold: null, hint: null });
			}
		},
		cameraFailed: (failure) => {
			if (screen === 'capture') {
				capturePhase = CapturePhase.camera_error({ message: getErrorMessage(failure) });
			}
		},
		cameraStopped: () => {
			handles.stream = null;
			if (handles.videoNode !== null) handles.videoNode.srcObject = null;
		},
		clock: (next) => {
			now = next;
		},
		scan: scanAttendanceFrame,
		disposed: () => {
			handles.disposed = true;
			handles.scanSession = {};
			handles.stream = null;
			handles.human = null;
			handles.arcFace = null;
			handles.antiSpoof = null;
			narrator.stop();
		}
	});

	const voiceSwitch = create_switch({
		checked: () => voiceEnabled,
		on_change: (next) => {
			if (next !== voiceEnabled) toggleVoice();
		}
	});
</script>

{#snippet poweredByFooter()}
	<footer class="border-t bg-card/80 px-4 py-3 sm:px-6">
		<Inline justify="center" gap="sm" class="text-xs text-muted-foreground">
			<span>{ctx.t('kiosk.powered_by')}</span>
			<img
				src={norbitalLogo}
				alt={ctx.t('kiosk.brand_norbital')}
				class="size-4 rounded-xs object-contain"
			/>
			<span class="font-medium text-foreground">{ctx.t('kiosk.brand_norbital')}</span>
		</Inline>
	</footer>
{/snippet}

{#snippet setupHeader()}
	<Cluster
		as="header"
		justify="between"
		gap="md"
		class="min-h-16 border-b bg-card px-4 py-3 sm:px-6"
	>
		<Inline gap="sm">
			<img
				src={norbitalLogo}
				alt={ctx.t('kiosk.brand_norbital')}
				class="size-7 rounded-md object-contain"
			/>
			<div class="min-w-0">
				<p class="truncate text-heading">{ctx.t('kiosk.setup_title')}</p>
				<p class="text-meta">{ctx.t('kiosk.title')}</p>
			</div>
		</Inline>
		<div class="hidden text-right sm:block">
			<time datetime={now.toISOString()} class="block text-sm font-medium tabular-nums">
				{currentTime}
			</time>
			<p class="text-meta">{currentDate}</p>
		</div>
	</Cluster>
{/snippet}

{#snippet landingHeader()}
	<Cluster
		as="header"
		justify="between"
		gap="md"
		class="min-h-14 border-b bg-card/70 px-4 py-2.5 sm:px-6"
	>
		<Inline gap="sm" class="min-w-0">
			<Icon name="lucide:building-2" class="size-4 shrink-0 text-muted-foreground" />
			<span class="truncate text-sm font-medium">{companyDisplayName}</span>
		</Inline>
		<Inline gap="xs" aria-label={ctx.t('kiosk.tools')}>
			{#if manualEnabled}
				<Button variant="ghost" onclick={openManual}>
					<Icon name="lucide:keyboard" class="size-4" />
					<span class="hidden sm:inline">{ctx.t('kiosk.manual_entry')}</span>
				</Button>
			{/if}
			<Button
				{...voiceSwitch.attrs()}
				variant="ghost"
				size="icon"
				aria-label={voiceEnabled ? ctx.t('kiosk.voice_off') : ctx.t('kiosk.voice_on')}
			>
				<Icon name={voiceEnabled ? 'lucide:volume-2' : 'lucide:volume-x'} class="size-4" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				onclick={openSetup}
				aria-label={ctx.t('kiosk.station_settings')}
			>
				<Icon name="lucide:settings-2" class="size-4" />
			</Button>
		</Inline>
	</Cluster>
{/snippet}

{#snippet captureHeader()}
	<Cluster
		as="header"
		justify="between"
		gap="md"
		class="min-h-14 border-b bg-card px-4 py-2.5 sm:px-6"
	>
		<Inline gap="sm">
			<Button variant="ghost" onclick={returnToLanding}>
				<Icon name="lucide:arrow-left" class="size-4" />
				{ctx.t('kiosk.back_to_start')}
			</Button>
			<span class="hidden text-border sm:inline">|</span>
			<p class="hidden truncate text-sm font-medium sm:block">
				{ctx.t('kiosk.company_hrms', { name: companyDisplayName })}
			</p>
		</Inline>
		<div class="text-right">
			<time datetime={now.toISOString()} class="block text-sm font-medium tabular-nums">
				{currentTime}
			</time>
			<p class="hidden text-meta sm:block">{currentDate}</p>
		</div>
	</Cluster>
{/snippet}

<Bound size="fill">
	{#key sessionId}
		<div {@attach session.attach} class="contents">
			{#if screen === 'setup'}
				<!-- SCREEN 1: PRE-ENTRY ENTITY SETUP & PERSISTENT URL CONFIGURATION -->
				<Cover
					as="main"
					size="fill"
					top={setupHeader}
					bottom={poweredByFooter}
					gap="none"
					class="bg-background text-foreground"
				>
					<Scroll name={ctx.t('kiosk.setup_title')} size="fill" inset>
						<Center measure="narrow" class="py-8">
							<Surface tone="card" padding="lg" radius="control" class="w-full border">
								<Stack gap="lg">
									<Stack gap="xs">
										<h1 class="text-heading">{ctx.t('kiosk.setup_heading')}</h1>
										<p class="text-sm text-muted-foreground">{ctx.t('kiosk.setup_description')}</p>
									</Stack>

									<Stack gap="sm" data-kiosk-company>
										<label for="kiosk-entity-search" class="text-label">
											{ctx.t('kiosk.entity')}
										</label>
										{#if entityRows.length > 5}
											<Input
												id="kiosk-entity-search"
												type="search"
												placeholder={ctx.t('kiosk.search_entity_placeholder')}
												bind:value={setupSearch}
											/>
										{/if}
										{#if companies?.loading}
											<Inline gap="sm" class="py-4 text-sm text-muted-foreground">
												<Spinner class="size-4" label={ctx.t('kiosk.preparing')} />
												{ctx.t('kiosk.loading_entities')}
											</Inline>
										{:else if companies?.error}
											<p role="alert" class="text-sm text-destructive">
												{companies.error.message}
											</p>
										{:else if filteredEntities.length === 0}
											<p class="py-2 text-sm text-muted-foreground">
												{ctx.t('kiosk.no_entities_found')}
											</p>
										{:else}
											<Stack
												as="ul"
												gap="none"
												divided
												class="max-h-64 overflow-y-auto rounded-lg border"
												role="radiogroup"
												aria-label={ctx.t('kiosk.entity')}
											>
												{#each filteredEntities as entity (entity.id)}
													{@const selected = setupEntityId === entity.id}
													<li>
														<button
															type="button"
															role="radio"
															aria-checked={selected}
															onclick={() => {
																setupEntityId = entity.id;
															}}
															class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted {selected
																? 'bg-primary/5 font-medium text-foreground'
																: ''}"
														>
															<Inline as="span" gap="sm" class="min-w-0">
																<Icon
																	name="lucide:building-2"
																	class="size-4 shrink-0 text-muted-foreground"
																/>
																<span class="truncate text-sm">{entity.name}</span>
															</Inline>
															{#if selected}
																<Icon
																	name="lucide:circle-check"
																	class="size-4 shrink-0 text-primary"
																/>
															{/if}
														</button>
													</li>
												{/each}
											</Stack>
										{/if}
									</Stack>

									<Stack gap="sm" class="border-t pt-4">
										<p class="text-label">{ctx.t('kiosk.station_options')}</p>
										<label for="setup-voice" class="block cursor-pointer text-sm">
											<Inline as="span" gap="sm">
												<Checkbox id="setup-voice" bind:checked={voiceEnabled} />
												{ctx.t('kiosk.option_voice')}
											</Inline>
										</label>
										<label for="setup-manual" class="block cursor-pointer text-sm">
											<Inline as="span" gap="sm">
												<Checkbox id="setup-manual" bind:checked={manualEnabled} />
												{ctx.t('kiosk.option_manual')}
											</Inline>
										</label>
									</Stack>

									{#if setupEntityId !== null}
										<Surface tone="subtle" padding="sm" radius="control">
											<Stack gap="xs">
												<p class="text-xs font-medium text-muted-foreground">
													{ctx.t('kiosk.persistent_url_label')}
												</p>
												<p class="truncate font-mono text-xs text-foreground">{setupUrlPreview}</p>
											</Stack>
										</Surface>
									{/if}

									<Button
										size="lg"
										class="w-full"
										disabled={setupEntityId === null || !companyById.has(setupEntityId)}
										onclick={launchKiosk}
									>
										{ctx.t('kiosk.launch_kiosk')}
										<Icon name="lucide:arrow-right" class="size-4" />
									</Button>
								</Stack>
							</Surface>
						</Center>
					</Scroll>
				</Cover>
			{:else if screen === 'landing'}
				<!-- SCREEN 2: BRANDED LANDING SPOT WITH EXPLICIT "RECORD ATTENDANCE" BUTTON -->
				<Cover
					as="main"
					size="fill"
					top={landingHeader}
					bottom={poweredByFooter}
					gap="none"
					class="bg-background text-foreground"
				>
					<Stack align="center" justify="center" size="fill" gap="lg" class="px-5 py-6 text-center">
						<!-- Company HRMS + Logo -->
						<Stack align="center" gap="sm">
							{#if companyLogoUrl !== null}
								<img
									src={companyLogoUrl}
									alt={companyDisplayName}
									class="size-16 rounded-xl border bg-card object-contain p-2 shadow-xs"
								/>
							{:else}
								<Frame
									ratio="square"
									class="size-16 rounded-xl border bg-card text-subhead font-medium shadow-xs"
								>
									<span>{companyInitials}</span>
								</Frame>
							{/if}
							<Stack gap="none" align="center">
								<h1 class="text-heading tracking-tight">
									{ctx.t('kiosk.company_hrms', { name: companyDisplayName })}
								</h1>
								<p class="text-sm text-muted-foreground">{ctx.t('kiosk.title')}</p>
							</Stack>
						</Stack>

						<!-- Live Time & Date -->
						<Stack align="center" gap="none">
							<time datetime={now.toISOString()} class="text-metric tracking-tight tabular-nums">
								{currentTime}
							</time>
							<p class="mt-1 text-sm text-muted-foreground">{currentDate}</p>
						</Stack>

						<!-- Centerpiece: Norbius Icon -->
						<div class="flex flex-col items-center gap-2 py-2">
							<NorbiusStrip
								size={72}
								state={engine._tag === 'ready'
									? 'ready'
									: engine._tag === 'warming'
										? 'working'
										: 'error'}
								label={ctx.t('kiosk.brand_norbius')}
							/>
						</div>

						<!-- Explicit Record Attendance CTA -->
						<Stack align="center" gap="md" class="w-full max-w-xs">
							{#if engine._tag === 'ready'}
								<Button size="lg" class="h-14 w-full text-base" onclick={startAttendanceCapture}>
									<Icon name="lucide:scan-face" class="size-5" />
									{ctx.t('kiosk.record_attendance')}
								</Button>
							{:else if engine._tag === 'warming'}
								<Button size="lg" class="h-14 w-full text-base" disabled>
									<Spinner class="size-5" label={ctx.t('kiosk.preparing')} />
									{engine.downloadPct > 0 && engine.downloadPct < 100
										? ctx.t('face.downloading_model', { percent: engine.downloadPct })
										: ctx.t('kiosk.preparing')}
								</Button>
							{:else}
								<Surface tone="subtle" padding="md" radius="control" class="w-full text-center">
									<Stack gap="sm" align="center">
										<p class="text-sm font-medium text-destructive">
											{ctx.t('kiosk.engine_unavailable')}
										</p>
										<p class="text-xs text-muted-foreground">
											{engine._tag === 'unavailable'
												? ctx.t('kiosk.engine_unavailable_detail', {
														models: engine.models.join(', ')
													})
												: engine.message}
										</p>
										<Button variant="secondary" onclick={reboot}>
											<Icon name="lucide:refresh-cw" class="size-4" />
											{ctx.t('kiosk.retry')}
										</Button>
									</Stack>
								</Surface>
							{/if}

							{#if manualEnabled}
								<Button variant="ghost" onclick={openManual}>
									<Icon name="lucide:keyboard" class="size-4" />
									{ctx.t('kiosk.manual_entry')}
								</Button>
							{/if}
						</Stack>
					</Stack>
				</Cover>
			{:else if screen === 'capture'}
				<!-- SCREEN 3: COMPACT SINGLE-COLUMN CAPTURE & RESULT (iPhone / iPad / Desktop) -->
				<Cover
					as="main"
					size="fill"
					top={captureHeader}
					bottom={poweredByFooter}
					gap="none"
					class="bg-background text-foreground"
				>
					{#if capturePhase._tag === 'camera_error'}
						<Stack align="center" justify="center" size="fill" gap="md" class="px-6 text-center">
							<Frame ratio="square" class="size-14 rounded-full bg-destructive/10 text-destructive">
								<Icon name="lucide:camera-off" class="size-7" />
							</Frame>
							<Stack gap="xs" align="center">
								<h1 class="text-heading">{ctx.t('kiosk.camera_unavailable')}</h1>
								<p class="max-w-sm text-sm text-muted-foreground">
									{capturePhase.message || ctx.t('kiosk.camera_help')}
								</p>
							</Stack>
							<Inline gap="sm">
								<Button onclick={retryCapture}>
									<Icon name="lucide:refresh-cw" class="size-4" />
									{ctx.t('kiosk.retry')}
								</Button>
								<Button variant="ghost" onclick={returnToLanding}>
									{ctx.t('kiosk.done')}
								</Button>
							</Inline>
						</Stack>
					{:else}
						<Scroll name={ctx.t('kiosk.identity')} size="fill">
							<Stack
								align="center"
								justify="center"
								size="fill"
								gap="md"
								class="mx-auto w-full max-w-sm px-4 py-5"
							>
								<!-- Compact circular camera aperture with radial progress ring -->
								<section
									class="relative flex size-60 items-center justify-center sm:size-68"
									aria-label={ctx.t('kiosk.camera')}
								>
									<svg
										viewBox="0 0 280 280"
										class="pointer-events-none absolute inset-0 size-full -rotate-90"
										aria-hidden="true"
									>
										<circle
											cx="140"
											cy="140"
											r="130"
											fill="none"
											stroke="currentColor"
											stroke-width="6"
											class="text-border"
										/>
										<circle
											cx="140"
											cy="140"
											r="130"
											fill="none"
											stroke="currentColor"
											stroke-width="6"
											stroke-linecap="round"
											stroke-dasharray={RING_CIRCUMFERENCE}
											stroke-dashoffset={RING_CIRCUMFERENCE *
												(1 -
													(capturePhase._tag === 'done'
														? 1
														: capturePhase._tag === 'matching' || capturePhase._tag === 'working'
															? 1
															: captureProgress))}
											class="transition-all duration-150 {capturePhase._tag === 'done'
												? 'text-success'
												: capturePhase._tag === 'blocked' ||
													  capturePhase._tag === 'unknown' ||
													  capturePhase._tag === 'rejected'
													? 'text-tone-warning-text'
													: 'text-success'}"
										/>
									</svg>

									<div
										class="relative size-52 overflow-hidden rounded-full border-2 bg-foreground shadow-xs sm:size-60 {capturePhase._tag ===
										'done'
											? 'border-success'
											: capturePhase._tag === 'blocked' ||
												  capturePhase._tag === 'unknown' ||
												  capturePhase._tag === 'rejected'
												? 'border-tone-warning-border'
												: 'border-border'}"
									>
										<video
											{@attach attachVideo}
											playsinline
											autoplay
											muted
											class="size-full -scale-x-100 object-cover"
										></video>

										{#if capturePhase._tag === 'opening_camera'}
											<div
												class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55"
											>
												<Spinner class="size-7 text-white" label={ctx.t('kiosk.opening_camera')} />
											</div>
										{:else if capturePhase._tag === 'done'}
											<div class="absolute inset-0 flex items-center justify-center bg-success/20">
												<Frame
													ratio="square"
													class="size-14 rounded-full bg-success text-white shadow-sm"
												>
													<Icon name="lucide:check" class="size-8" />
												</Frame>
											</div>
										{/if}
									</div>
								</section>

								<!-- Compact single-column status / verdict card -->
								{#if capturePhase._tag === 'done'}
									{@const c = capturePhase.candidate}
									{@const p = capturePhase.punch}
									<Surface
										tone="card"
										padding="md"
										radius="control"
										class="w-full border border-success/30 bg-success/5"
									>
										<Stack gap="sm" role="status" aria-live="polite">
											<Cluster justify="between" align="center" gap="sm">
												<Inline align="center" gap="xs" class="text-success">
													<Icon name="lucide:circle-check" class="size-5 shrink-0" />
													<span class="text-sm font-medium">
														{p.status === 'out'
															? ctx.t('kiosk.recorded_out')
															: ctx.t('kiosk.recorded_in')}
													</span>
												</Inline>
												<span class="font-mono text-sm font-medium tabular-nums text-success">
													{punchTime(ctx.locale, p.time)}
												</span>
											</Cluster>
											<div class="border-t pt-2.5 text-sm">
												<p class="truncate font-medium">{c.employeeName}</p>
												<p class="text-meta">
													{ctx.t('kiosk.employee_number')}:
													<span class="font-mono">{c.employeeNumber}</span>
												</p>
												{#if p.shiftLabel !== null}
													<p class="mt-1 text-xs text-muted-foreground">
														{ctx.t('kiosk.matched_shift')}: {p.shiftLabel} ·
														{ctx.t('kiosk.schedule_source')}:
														{p.source === 'roster'
															? ctx.t('kiosk.source_roster')
															: ctx.t('kiosk.source_shift_pattern')}
													</p>
												{/if}
											</div>
										</Stack>
									</Surface>
									<Button class="w-full" onclick={returnToLanding}>
										{ctx.t('kiosk.done')}
									</Button>
								{:else if capturePhase._tag === 'blocked'}
									{@const c = capturePhase.candidate}
									{@const b = blockedStatus(capturePhase.punch)}
									<Surface
										tone="card"
										padding="md"
										radius="control"
										class="w-full border {STATUS_TONE_CLASSES[b.tone]}"
									>
										<Inline align="start" gap="sm" role="status" aria-live="polite">
											<Icon name={b.icon} class="mt-0.5 size-5 shrink-0" />
											<Stack gap="xs" class="min-w-0">
												<p class="text-sm font-medium">{b.title}</p>
												<p class="truncate text-xs">
													{c.employeeName} · <span class="font-mono">{c.employeeNumber}</span>
												</p>
												<p class="text-xs opacity-90">{b.detail}</p>
											</Stack>
										</Inline>
									</Surface>
									<Button variant="secondary" class="w-full" onclick={returnToLanding}>
										{ctx.t('kiosk.done')}
									</Button>
								{:else if capturePhase._tag === 'unknown'}
									<Surface tone="card" padding="md" radius="control" class="w-full border">
										<Stack gap="sm" role="status" aria-live="polite">
											<Inline align="start" gap="sm">
												<Icon name="lucide:user-round-question" class="mt-0.5 size-5 shrink-0" />
												<div class="min-w-0">
													<p class="text-sm font-medium">{ctx.t('kiosk.unknown_person')}</p>
													<p class="mt-0.5 text-xs text-muted-foreground">
														{capturePhase.ambiguous
															? ctx.t('kiosk.ambiguous_hint')
															: ctx.t('kiosk.unknown_hint')}
													</p>
												</div>
											</Inline>
											<Inline gap="sm">
												<Button variant="secondary" class="flex-1" onclick={retryCapture}>
													<Icon name="lucide:refresh-cw" class="size-4" />
													{ctx.t('kiosk.retry')}
												</Button>
												<Button variant="ghost" class="flex-1" onclick={returnToLanding}>
													{ctx.t('kiosk.done')}
												</Button>
											</Inline>
										</Stack>
									</Surface>
								{:else if capturePhase._tag === 'rejected'}
									<Surface tone="card" padding="md" radius="control" class="w-full border">
										<Stack gap="sm" role="status" aria-live="polite">
											<Inline align="start" gap="sm">
												<Icon
													name={capturePhase.notice.icon}
													class="mt-0.5 size-5 shrink-0 text-destructive"
												/>
												<div class="min-w-0">
													<p class="text-sm font-medium">{capturePhase.notice.title}</p>
													<p class="mt-0.5 text-xs text-muted-foreground">
														{capturePhase.notice.detail}
													</p>
												</div>
											</Inline>
											<Inline gap="sm">
												<Button variant="secondary" class="flex-1" onclick={retryCapture}>
													{ctx.t('kiosk.retry')}
												</Button>
												<Button variant="ghost" class="flex-1" onclick={returnToLanding}>
													{ctx.t('kiosk.done')}
												</Button>
											</Inline>
										</Stack>
									</Surface>
								{:else}
									<Stack
										align="center"
										gap="xs"
										class="w-full text-center"
										role="status"
										aria-live="polite"
									>
										<Inline
											align="center"
											justify="center"
											gap="xs"
											class="rounded-full px-4 py-1.5 text-sm font-medium {STATUS_TONE_CLASSES[
												captureStatus.tone
											]} border"
										>
											{#if capturePhase._tag === 'matching' || capturePhase._tag === 'working' || capturePhase._tag === 'opening_camera'}
												<Spinner class="size-4" label={captureStatus.title} />
											{:else}
												<Icon name={captureStatus.icon} class="size-4" />
											{/if}
											<span>
												{capturePhase._tag === 'scanning' && captureProgress > 0
													? ctx.t('kiosk.verifying_progress', {
															percent: Math.round(captureProgress * 100)
														})
													: captureStatus.title}
											</span>
										</Inline>
										<p class="text-xs text-muted-foreground">{captureStatus.detail}</p>
									</Stack>
								{/if}
							</Stack>
						</Scroll>
					{/if}
				</Cover>
			{:else}
				<!-- SCREEN 4: MANUAL ENTRY -->
				<Cover
					as="main"
					size="fill"
					top={captureHeader}
					bottom={poweredByFooter}
					gap="none"
					class="bg-background text-foreground"
				>
					<Scroll name={ctx.t('kiosk.manual_entry')} size="fill" inset class="bg-muted/40">
						{#key companyId}
							<ManualTab
								{ctx}
								{companyId}
								ondone={returnToLanding}
								onworkingchange={(value) => {
									manualWorking = value;
								}}
							/>
						{/key}
					</Scroll>
				</Cover>
			{/if}
		</div>
	{/key}
</Bound>
