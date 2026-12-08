<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { createKioskSession } from './kiosk_session.svelte.js';
	import { Clock, Data, Effect, Match, Result } from 'effect';
	import { create_switch, watch } from '@norbital-ai/ui/behaviors';
	/**
	 * The attendance kiosk:
	 * 1. Setup gate (when no valid `?entity=<id>` URL param is locked) configures entity, voice, and
	 *    manual entry options and persists them directly into the URL for tablet/MDM deployment.
	 * 2. The station card, in the access pages' card look: the company, a large Norbius mark that scales with the
	 *    screen, the live clock and one action. Face recognition loads (with its real download progress) and the
	 *    camera warms up as the kiosk opens; nothing is analysed until "Record attendance".
	 * 3. Capture, in the same card: live frames are matched against the enrolled faces already loaded on the device and
	 *    settle on the first clear, live match; the punch is planned from the station's loaded roster day (roster entry
	 *    or shift pattern, overnight clock-out, holidays and full-day leave) and written once.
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
	import ModelStatus, { type ModelStatus as ModelLoad } from './model_status.svelte';
	import {
		punchTime,
		punchWork,
		rangeCovers,
		stationAttendance,
		stationCatalogue,
		stationDay,
		stationOf,
		stationStints,
		stationZone,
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
	import { prepareGallery } from './embed.js';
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
	import { kioskHoldProgress, observeKioskHold, settleKioskHold, type KioskHold } from './hold.js';
	import { getErrorMessage } from '../../lib/foundation.js';
	import { nameInitials } from '../../lib/ui/person/profile_photo.js';

	let { ctx }: { ctx: PageContext } = $props();

	type Screen = 'setup' | 'landing' | 'capture' | 'manual';

	type EngineState = Data.TaggedEnum<{
		warming: { readonly progress: number | null };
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
		working: { readonly candidate: Candidate };
		done: { readonly candidate: Candidate; readonly punch: CommittedPunch };
		blocked: { readonly candidate: Candidate; readonly punch: BlockedPunch };
		unknown: { readonly ambiguous: boolean };
		rejected: { readonly candidate: Candidate | null; readonly notice: KioskStatus };
		camera_error: { readonly message: string };
	}>;
	const CapturePhase = Data.taggedEnum<CapturePhase>();

	/** The landing card's one action: ready to record, or the models' load (or its failure) in its place. */
	type Readiness = { readonly _tag: 'ready' } | ModelLoad;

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
	let engine = $state<EngineState>(EngineState.warming({ progress: null }));
	let capturePhase = $state<CapturePhase>(CapturePhase.opening_camera());
	let cameraFault = $state<string | null>(null);
	let manualWorking = $state(false);
	let now = $state(new Date());
	let cardWidth = $state(0);
	let viewportHeight = $state(0);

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

	// Everything a punch reads, loaded once and kept live: the enrolled faces, and the station's catalogue and day.
	const enrolled = $derived(
		companyId === null
			? null
			: ctx.query({
					employee_profile: {
						output: 'kiosk',
						where: { face_enrollment_status: { eq: 'APPROVED' } },
						fields: ['name', 'face_embedding', 'face_templates'],
						limit: 1000
					}
				})
	);
	const gallery = $derived(
		enrolled?.current === undefined ? null : prepareGallery(enrolled.current.employee_profile.rows)
	);
	const catalogue = $derived(companyId === null ? null : stationCatalogue(ctx, companyId));
	const zone = $derived(catalogue?.current === undefined ? null : stationZone(catalogue.current));
	const workDate = $derived(zone === null ? null : stationDay(zone, now.getTime()));
	const stints = $derived(
		catalogue?.current === undefined || workDate === null
			? null
			: stationStints(catalogue.current, workDate)
	);
	const attendance = $derived(
		companyId === null || workDate === null || stints === null
			? null
			: stationAttendance(ctx, companyId, workDate, stints)
	);
	const station = $derived(
		zone === null || catalogue?.current === undefined || attendance?.current === undefined
			? null
			: stationOf(zone, catalogue.current, attendance.current)
	);

	const readiness = $derived.by((): Readiness => {
		if (engine._tag === 'failed') return { _tag: 'failed', message: engine.message };
		if (engine._tag === 'unavailable')
			return {
				_tag: 'failed',
				message: ctx.t('kiosk.engine_unavailable_detail', { models: engine.models.join(', ') })
			};
		const loadError = enrolled?.error ?? catalogue?.error ?? attendance?.error;
		if (loadError != null) return { _tag: 'failed', message: loadError.message };
		if (catalogue?.current !== undefined && zone === null)
			return { _tag: 'failed', message: ctx.t('kiosk.station_unavailable') };
		if (engine._tag === 'warming') return { _tag: 'loading', progress: engine.progress };
		if (gallery === null || station === null) return { _tag: 'loading', progress: 1 };
		return { _tag: 'ready' };
	});

	const companyDisplayName = $derived(
		lockedEntityRow?.name ?? ctx.org?.name ?? ctx.t('kiosk.organization_fallback')
	);
	const companyLogoUrl = $derived(ctx.org?.logo ?? null);
	const companyInitials = $derived(nameInitials(companyDisplayName) || 'HR');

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

	/** Pixel sizes that follow the card and the screen, in 8 px steps: the Norbius mark and the camera lens. */
	const fit = (share: number, heightShare: number, min: number, max: number) =>
		Math.round(Math.max(min, Math.min(max, cardWidth * share, viewportHeight * heightShare)) / 8) *
		8;
	const markSize = $derived(fit(0.72, 0.3, 96, 320));
	const lensSize = $derived(fit(0.86, 0.42, 192, 360));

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
				working: ({ candidate }): KioskStatus => ({
					tone: 'neutral',
					icon: 'lucide:loader-circle',
					title: ctx.t('kiosk.identity_confirmed', { name: candidate.employeeName }),
					detail: ctx.t('kiosk.recording_detail')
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

	/** Begin a capture on the camera already open: frames are analysed from the next one on. */
	const beginScan = () => {
		handles.scanSession = {};
		handles.inFlight = false;
		handles.lastFrameTime = -1;
		capturePhase =
			cameraFault !== null
				? CapturePhase.camera_error({ message: cameraFault })
				: handles.stream === null
					? CapturePhase.opening_camera()
					: CapturePhase.scanning({ hold: null, hint: null });
		if (cameraFault === null) session.startScan();
	};

	const startAttendanceCapture = () => {
		if (companyId === null || readiness._tag !== 'ready') return;
		screen = 'capture';
		beginScan();
	};

	const retryCapture = () => {
		if (companyId === null) return;
		session.cancelReset();
		if (capturePhase._tag === 'camera_error') {
			cameraFault = null;
			session.restartCamera();
		}
		beginScan();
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
		const known = gallery;
		const here = station;
		if (
			screen !== 'capture' ||
			known === null ||
			here === null ||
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
		const stale = () =>
			handles.disposed || activeSession !== handles.scanSession || capturePhase._tag !== 'scanning';

		return yield* Effect.gen(function* () {
			const result = yield* Effect.tryPromise({
				try: (signal) =>
					human.detect(analyseCanvas).then((res) => {
						if (signal.aborted) human.reset();
						return res;
					}),
				catch: (cause) => new FaceUnavailable({ message: getErrorMessage(cause) })
			});
			if (stale()) return;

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
			if (stale()) return;

			const embedding = yield* extractArcFaceEmbedding(arcFace, aligned.rawRgba112);
			if (stale() || capturePhase._tag !== 'scanning') return;

			const nowMs = yield* Clock.currentTimeMillis;
			const yawDeg = ((face.rotation?.angle.yaw ?? 0) * 180) / Math.PI;
			const pitchDeg = ((face.rotation?.angle.pitch ?? 0) * 180) / Math.PI;
			const hold = observeKioskHold(
				capturePhase.hold,
				{ embedding, quality: quality.qualityScore, liveScore, yawDeg, pitchDeg },
				nowMs
			);
			if (hold === null) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: 'live_face_required' });
				return;
			}
			// matched on the device against the enrolled faces already loaded: no read per frame
			const verdict = settleKioskHold(hold, known);
			if (verdict._tag === 'continue') {
				capturePhase = CapturePhase.scanning({
					hold,
					hint: hold.needsMicroMotion ? 'move_slightly' : null
				});
				return;
			}

			const matched = verdict.result;
			if (matched._tag !== 'match') {
				capturePhase = CapturePhase.unknown({ ambiguous: matched._tag === 'ambiguous' });
				narrator.say('identity_unknown');
				scheduleReturnToLanding(2000);
				return;
			}
			const day = stationDay(here.timeZone, nowMs);
			const stint = here.employments.find(
				(row) => row.employee_id === matched.id && rangeCovers(row.effective_range, day)
			);
			if (stint === undefined) {
				rejectCapture(
					{
						tone: 'warning',
						icon: 'lucide:badge-alert',
						title: matched.name,
						detail: ctx.t('kiosk.no_active_contract_in_entity')
					},
					'no_active_employment'
				);
				return;
			}

			const candidate: Candidate = {
				employeeName: matched.name,
				employmentId: stint.id,
				employeeNumber: stint.employee_number
			};
			capturePhase = CapturePhase.working({ candidate });
			// planned from the loaded day and written once; success is the write's acceptance
			const punch = yield* punchWork(ctx, here, candidate.employmentId, 'FACE');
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
			cameraFault = null;
			engine = EngineState.warming({ progress: null });
		},
		progress: (ratio) => {
			if (engine._tag === 'warming')
				engine = EngineState.warming({ progress: Math.max(engine.progress ?? 0, ratio) });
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
			cameraFault = null;
			if (handles.videoNode !== null) showStream(handles.videoNode, stream);
			if (screen === 'capture' && capturePhase._tag === 'opening_camera') {
				capturePhase = CapturePhase.scanning({ hold: null, hint: null });
			}
		},
		cameraFailed: (failure) => {
			cameraFault = getErrorMessage(failure);
			if (screen === 'capture') {
				session.stopScan();
				capturePhase = CapturePhase.camera_error({ message: cameraFault });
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

	// the camera warms up with the kiosk: open on the station card and during capture, closed elsewhere
	watch(
		() => screen === 'landing' || screen === 'capture',
		(open) => session.camera(open)
	);

	const voiceSwitch = create_switch({
		checked: () => voiceEnabled,
		on_change: (next) => {
			if (next !== voiceEnabled) toggleVoice();
		}
	});
</script>

<svelte:window bind:innerHeight={viewportHeight} />

{#snippet poweredByFooter()}
	<footer class="px-4 py-3">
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

{#snippet stationBar()}
	<Cluster as="header" justify="between" gap="md" class="min-h-14 px-4 py-2.5">
		{#if screen === 'capture'}
			<Button variant="ghost" onclick={returnToLanding}>
				<Icon name="lucide:arrow-left" class="size-4" />
				{ctx.t('kiosk.back_to_start')}
			</Button>
		{:else}
			<span></span>
		{/if}
		<Inline gap="xs" aria-label={ctx.t('kiosk.tools')}>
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

<!-- The card's identity row, as the access card's: what this is, then the company it records for. -->
{#snippet stationIdentity()}
	<Inline as="header" gap="sm" class="w-full min-w-0 border-b pb-4 text-left">
		{#if companyLogoUrl !== null}
			<img
				src={companyLogoUrl}
				alt=""
				class="size-10 shrink-0 rounded-md border bg-background object-contain p-1"
			/>
		{:else}
			<Frame
				ratio="square"
				class="size-10 shrink-0 rounded-md border bg-background text-sm font-medium"
			>
				<span>{companyInitials}</span>
			</Frame>
		{/if}
		<Stack gap="none" class="min-w-0">
			<p class="text-overline">{ctx.t('kiosk.title')}</p>
			<p class="truncate text-base font-medium text-foreground">{companyDisplayName}</p>
		</Stack>
	</Inline>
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
			{:else if screen === 'landing' || screen === 'capture'}
				<!-- SCREENS 2 & 3: THE STATION CARD (landing, then capture in the same card) -->
				<Cover
					as="main"
					size="fill"
					top={stationBar}
					bottom={poweredByFooter}
					gap="none"
					class="bg-background text-foreground"
				>
					<Scroll name={ctx.t('kiosk.title')} size="fill" inset layout="stack" align="center">
						<Surface
							as="section"
							tone="card"
							radius="overlay"
							padding="lg"
							class="my-auto w-full max-w-lg"
							aria-label={ctx.t('kiosk.company_hrms', { name: companyDisplayName })}
						>
							<div bind:clientWidth={cardWidth}>
								<Stack gap="lg" align="center" class="text-center">
									{@render stationIdentity()}
									{#if screen === 'landing'}
										<NorbiusStrip
											size={markSize}
											state={readiness._tag === 'ready'
												? 'ready'
												: readiness._tag === 'loading'
													? 'working'
													: 'error'}
											label={ctx.t('kiosk.brand_norbius')}
										/>
										<Stack gap="none" align="center">
											<time datetime={now.toISOString()} class="text-metric tabular-nums">
												{currentTime}
											</time>
											<p class="text-sm text-muted-foreground">{currentDate}</p>
										</Stack>
										<Stack gap="sm" class="w-full">
											<!-- one fixed slot: the load, its failure or the action, without moving the card -->
											<Stack justify="center" class="min-h-14 w-full text-left">
												{#if readiness._tag === 'ready'}
													<Button
														size="lg"
														class="h-14 w-full text-base"
														onclick={startAttendanceCapture}
													>
														<Icon name="lucide:scan-face" class="size-5" />
														{ctx.t('kiosk.record_attendance')}
													</Button>
												{:else}
													<ModelStatus {ctx} status={readiness} onretry={reboot} />
												{/if}
											</Stack>
											{#if manualEnabled}
												<Button variant="ghost" class="w-full" onclick={openManual}>
													<Icon name="lucide:keyboard" class="size-4" />
													{ctx.t('kiosk.manual_entry')}
												</Button>
											{/if}
										</Stack>
									{:else if capturePhase._tag === 'camera_error'}
										<Frame
											ratio="square"
											class="size-14 rounded-full bg-destructive/10 text-destructive"
										>
											<Icon name="lucide:camera-off" class="size-7" />
										</Frame>
										<Stack gap="xs" align="center">
											<h1 class="text-heading">{ctx.t('kiosk.camera_unavailable')}</h1>
											<p class="text-sm break-words text-muted-foreground">
												{capturePhase.message || ctx.t('kiosk.camera_help')}
											</p>
										</Stack>
										<Stack gap="sm" class="w-full">
											<Button class="w-full" onclick={retryCapture}>
												<Icon name="lucide:refresh-cw" class="size-4" />
												{ctx.t('kiosk.retry')}
											</Button>
											<Button variant="ghost" class="w-full" onclick={returnToLanding}>
												{ctx.t('kiosk.done')}
											</Button>
										</Stack>
									{:else}
										<!-- circular camera aperture with its progress ring -->
										<section
											class="relative grid place-items-center"
											style="width: {lensSize}px; height: {lensSize}px"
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
												{#if capturePhase._tag === 'done' || capturePhase._tag === 'working' || captureProgress > 0}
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
																(capturePhase._tag === 'done' || capturePhase._tag === 'working'
																	? 1
																	: captureProgress))}
														class="text-success transition-[stroke-dashoffset] duration-150"
													/>
												{/if}
											</svg>
											<div
												class="relative size-[86%] overflow-hidden rounded-full border-2 bg-foreground {capturePhase._tag ===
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
													<div class="absolute inset-0 grid place-items-center bg-black/55">
														<Spinner
															class="size-7 text-white"
															label={ctx.t('kiosk.opening_camera')}
														/>
													</div>
												{:else if capturePhase._tag === 'done'}
													<div class="absolute inset-0 grid place-items-center bg-success/20">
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

										{#if capturePhase._tag === 'done'}
											{@const c = capturePhase.candidate}
											{@const p = capturePhase.punch}
											<Stack gap="sm" class="w-full text-left" role="status" aria-live="polite">
												<Cluster justify="between" align="center" gap="sm" class="text-success">
													<Inline align="center" gap="xs">
														<Icon name="lucide:circle-check" class="size-5 shrink-0" />
														<span class="text-sm font-medium">
															{p.status === 'out'
																? ctx.t('kiosk.recorded_out')
																: ctx.t('kiosk.recorded_in')}
														</span>
													</Inline>
													<span class="font-mono text-sm font-medium tabular-nums">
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
												class="w-full border text-left {STATUS_TONE_CLASSES[b.tone]}"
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
										{:else if capturePhase._tag === 'unknown' || capturePhase._tag === 'rejected'}
											{@const notice =
												capturePhase._tag === 'rejected'
													? capturePhase.notice
													: {
															icon: 'lucide:user-round-question',
															title: ctx.t('kiosk.unknown_person'),
															detail: capturePhase.ambiguous
																? ctx.t('kiosk.ambiguous_hint')
																: ctx.t('kiosk.unknown_hint')
														}}
											<Inline
												align="start"
												gap="sm"
												class="w-full text-left"
												role="status"
												aria-live="polite"
											>
												<Icon name={notice.icon} class="mt-0.5 size-5 shrink-0" />
												<div class="min-w-0">
													<p class="text-sm font-medium">{notice.title}</p>
													<p class="mt-0.5 text-xs text-muted-foreground">{notice.detail}</p>
												</div>
											</Inline>
											<Inline gap="sm" class="w-full">
												<Button variant="secondary" class="flex-1" onclick={retryCapture}>
													<Icon name="lucide:refresh-cw" class="size-4" />
													{ctx.t('kiosk.retry')}
												</Button>
												<Button variant="ghost" class="flex-1" onclick={returnToLanding}>
													{ctx.t('kiosk.done')}
												</Button>
											</Inline>
										{:else}
											<Stack
												align="center"
												gap="xs"
												class="min-h-14 w-full justify-center"
												role="status"
												aria-live="polite"
											>
												<Inline
													align="center"
													justify="center"
													gap="xs"
													class="rounded-full border px-4 py-1.5 text-sm font-medium {STATUS_TONE_CLASSES[
														captureStatus.tone
													]}"
												>
													{#if capturePhase._tag === 'working' || capturePhase._tag === 'opening_camera'}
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
									{/if}
								</Stack>
							</div>
						</Surface>
					</Scroll>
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
								{station}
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
