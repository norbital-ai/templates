<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { createKioskSession } from './kiosk_session.svelte.js';
	import { Clock, Data, Effect, Result } from 'effect';
	import { create_clipboard, create_switch, watch } from '@norbital-ai/ui/behaviors';
	/**
	 * The attendance kiosk:
	 * 1. Setup gate (when no valid `?entity=<id>` URL param is locked) configures entity, voice, and
	 *    manual entry options and persists them directly into the URL for tablet/MDM deployment.
	 * 2. The station card, in the access pages' card look: the company, a large Norbius mark that scales with the
	 *    screen, the live clock and one action. Face recognition loads (with its real download progress) and the
	 *    camera warms up as the kiosk opens; nothing is analysed until "Record attendance".
	 * 3. Capture, in the same card: live frames are matched against the enrolled faces already loaded on the device and
	 *    settle on the first clear, live match; only then is the punch asked of the server (`kiosk_punch`), which stamps
	 *    the time, finds the work day and the shift, writes the roster day and answers what the card shows.
	 */
	import type { Id, MessageKey } from '@norbital-ai/fuselage';
	import { Button, Checkbox, Combobox, Icon, Spinner, Surface, initials } from '@norbital-ai/ui';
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
	import { notRostered, punchTime, stationFacesRead, type Punch } from './punch.js';
	import type { QualityFailureReason } from '../../service/face_enrollment/+service.js';
	import { BLOCKER_TEXT, detectFaces, readFace, type FaceEngines } from './engines.js';
	import { drawVideoFrame, showStream } from './face.js';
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
	import { kioskHoldProgress, observeKioskHold, settleKioskHold, type KioskHold } from './hold.js';
	import { getErrorMessage } from '../../service/foundation/+service.js';

	let { ctx }: { ctx: AppPageContext<'attendance', 'clock'> } = $props();

	type Screen = 'setup' | 'landing' | 'capture' | 'manual';

	type EngineState = Data.TaggedEnum<{
		warming: { readonly progress: number | null };
		ready: {};
		unavailable: { readonly models: readonly string[] };
		failed: { readonly message: string };
	}>;
	const EngineState = Data.taggedEnum<EngineState>();

	type CaptureHint = QualityFailureReason | 'live_face_required' | 'move_slightly';

	type Notice = Readonly<{ icon: string; title: string; detail: string }>;
	type StatusTone = 'neutral' | 'warning';

	type CapturePhase = Data.TaggedEnum<{
		opening_camera: {};
		scanning: { readonly hold: KioskHold | null; readonly hint: CaptureHint | null };
		working: { readonly name: string };
		done: {
			readonly name: string;
			readonly punch: Extract<Punch, { outcome: 'clocked_in' | 'clocked_out' }>;
		};
		blocked: {
			readonly name: string;
			readonly punch: Extract<Punch, { outcome: 'too_soon' | 'not_rostered' }>;
		};
		rejected: { readonly notice: Notice };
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
	let voiceEnabled = $state(urlParams.voiceEnabled ?? storedSettings.voiceEnabled);
	let manualEnabled = $state(urlParams.manualEnabled ?? storedSettings.manualEnabled);
	let screen = $state<Screen>(urlParams.entityId !== null ? 'landing' : 'setup');
	let engine = $state<EngineState>(EngineState.warming({ progress: null }));
	let capturePhase = $state<CapturePhase>(CapturePhase.opening_camera());
	let cameraFault = $state<string | null>(null);
	let now = $state(new Date());
	let cardWidth = $state(0);
	let viewportHeight = $state(0);

	const RING_CIRCUMFERENCE = 2 * Math.PI * 130;

	const handles: {
		videoNode: HTMLVideoElement | null;
		stream: MediaStream | null;
		engines: FaceEngines | null;
		inFlight: boolean;
		lastFrameTime: number;
		scanSession: object;
		disposed: boolean;
	} = {
		videoNode: null,
		stream: null,
		engines: null,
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
		warning: 'border-tone-warning-border bg-tone-warning-bg text-tone-warning-text'
	};

	const companies = $derived.by(() =>
		ctx.query.entity({ name: 'kiosk', order_by: { name: 'asc' }, limit: 200 })
	);
	const entityRows = $derived(companies?.current?.rows ?? []);
	const setupReady = $derived(entityRows.some((row) => row.id === setupEntityId));
	const lockedEntityRow = $derived(
		lockedEntityId === null ? null : (entityRows.find((e) => e.id === lockedEntityId) ?? null)
	);
	const companyId = $derived<Id<'entity'> | null>(lockedEntityRow?.id ?? null);

	// If the URL carried an entity id that does not exist once loaded, return to setup gate cleanly.
	watch(
		() =>
			lockedEntityId !== null &&
			!companies?.loading &&
			companies?.current !== undefined &&
			lockedEntityRow === null,
		(missing) => {
			if (!missing) return;
			lockedEntityId = null;
			screen = 'setup';
		}
	);

	// Loaded once and kept live: the enrolled faces to match against. A person's day is the server's to read.
	const enrolled = $derived(
		// fuselage-check:allow page-read-waterfall -- a station matches the faces of the one company it is set up for
		companyId === null ? null : ctx.query.employee_profile(stationFacesRead(companyId))
	);
	const gallery = $derived(
		enrolled?.current === undefined ? null : prepareGallery(enrolled.current.rows)
	);

	const readiness = $derived.by((): Readiness => {
		if (engine._tag === 'failed') return { _tag: 'failed', message: engine.message };
		if (engine._tag === 'unavailable')
			return {
				_tag: 'failed',
				message: ctx.t('kiosk.engine_unavailable_detail', { models: engine.models.join(', ') })
			};
		const loadError = enrolled?.error;
		if (loadError != null) return { _tag: 'failed', message: loadError.message };
		if (enrolled?.current !== undefined && enrolled.current.next !== null)
			return { _tag: 'failed', message: ctx.t('kiosk.too_many_faces') };
		if (engine._tag === 'warming') return { _tag: 'loading', progress: engine.progress };
		if (gallery === null) return { _tag: 'loading', progress: 1 };
		return { _tag: 'ready' };
	});

	const companyDisplayName = $derived(
		lockedEntityRow?.name ?? ctx.org?.name ?? ctx.t('kiosk.organization_fallback')
	);
	const companyLogoUrl = $derived(ctx.org?.logo ?? null);
	const companyInitials = $derived(
		initials(companyDisplayName) || ctx.t('kiosk.organization_initials_fallback')
	);

	const setupUrlPreview = $derived(
		buildKioskUrl(typeof window === 'undefined' ? '/attendance/clock' : window.location.href, {
			entityId: setupEntityId,
			voiceEnabled,
			manualEnabled
		})
	);
	const setupUrlClipboard = create_clipboard({ text: () => setupUrlPreview });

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

	const HINT_TEXT: Readonly<Record<CaptureHint, MessageKey>> = {
		...BLOCKER_TEXT,
		no_face: 'kiosk.no_face',
		too_far: 'kiosk.move_closer',
		flat_surface: 'kiosk.live_face_required',
		live_face_required: 'kiosk.live_face_required',
		move_slightly: 'kiosk.move_slightly'
	};

	const blockedStatus = (
		punch: Extract<Punch, { outcome: 'too_soon' | 'not_rostered' }>
	): Notice =>
		punch.outcome === 'not_rostered'
			? {
					icon: 'lucide:calendar-off',
					title: ctx.t('kiosk.not_scheduled_title'),
					detail: notRostered(ctx, punch)
				}
			: {
					icon: 'lucide:timer-reset',
					title: ctx.t('kiosk.too_soon'),
					detail: ctx.t('kiosk.too_soon_detail', { seconds: punch.seconds })
				};

	/** The pill under the lens while the camera opens, a face is read and the punch is written; no icon is a spinner. */
	const lensStatus = (
		phase: Extract<CapturePhase, { _tag: 'opening_camera' | 'scanning' | 'working' }>
	): Omit<Notice, 'icon'> & { readonly icon: string | null; readonly tone: StatusTone } => {
		if (phase._tag === 'opening_camera')
			return {
				tone: 'neutral',
				icon: null,
				title: ctx.t('kiosk.opening_camera'),
				detail: ctx.t('kiosk.waiting_for_face_hint')
			};
		if (phase._tag === 'working')
			return {
				tone: 'neutral',
				icon: null,
				title: ctx.t('kiosk.identity_confirmed', { name: phase.name }),
				detail: ctx.t('kiosk.recording_detail')
			};
		const { hint } = phase;
		const progress = kioskHoldProgress(phase.hold);
		return {
			tone: hint === null ? 'neutral' : 'warning',
			icon: hint === 'live_face_required' ? 'lucide:shield-alert' : 'lucide:scan-face',
			title:
				progress > 0
					? ctx.t('kiosk.verifying_progress', { percent: Math.round(progress * 100) })
					: ctx.t(hint === null ? 'kiosk.ready' : HINT_TEXT[hint]),
			detail: ctx.t(hint === null ? 'kiosk.hold_steady_capture' : 'kiosk.waiting_for_face_hint')
		};
	};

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

	const scheduleReturnToLanding = () => session.resumeAfter(2000, returnToLanding);

	const launchKiosk = () => {
		if (setupEntityId === null || !setupReady) return;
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

	const rejectCapture = (notice: Notice, phrase: KioskPhraseKey) => {
		capturePhase = CapturePhase.rejected({ notice });
		narrator.say(phrase);
		scheduleReturnToLanding();
	};

	const acceptPunch = (name: string, punch: Punch) => {
		if (punch.outcome === 'not_employed') {
			rejectCapture(
				{
					icon: 'lucide:badge-alert',
					title: name,
					detail: ctx.t('kiosk.no_active_contract_in_entity')
				},
				'no_active_employment'
			);
			return;
		}
		if (punch.outcome === 'too_soon' || punch.outcome === 'not_rostered') {
			capturePhase = CapturePhase.blocked({ name, punch });
			narrator.say(punch.outcome === 'too_soon' ? 'too_soon' : 'refused');
		} else {
			capturePhase = CapturePhase.done({ name, punch });
			narrator.say(punch.outcome === 'clocked_out' ? 'checked_out' : 'checked_in');
		}
		scheduleReturnToLanding();
	};

	const scanAttendanceFrame = Effect.fnUntraced(function* () {
		const known = gallery;
		const company = companyId;
		const { engines, videoNode } = handles;
		if (
			screen !== 'capture' ||
			known === null ||
			company === null ||
			capturePhase._tag !== 'scanning' ||
			engines === null ||
			videoNode === null ||
			handles.inFlight ||
			videoNode.currentTime === handles.lastFrameTime ||
			!drawVideoFrame(videoNode, engines.analyse)
		)
			return;

		handles.lastFrameTime = videoNode.currentTime;
		handles.inFlight = true;
		const activeSession = handles.scanSession;
		const stale = () =>
			handles.disposed || activeSession !== handles.scanSession || capturePhase._tag !== 'scanning';

		return yield* Effect.gen(function* () {
			const faces = yield* detectFaces(engines);
			if (stale()) return;
			const [face] = faces;
			if (face === undefined || faces.length > 1) {
				capturePhase = CapturePhase.scanning({
					hold: null,
					hint: face === undefined ? 'no_face' : 'multiple_faces'
				});
				return;
			}
			if (face.mesh === undefined) return;
			const read = yield* readFace(engines, face, faces.length);
			if (stale() || capturePhase._tag !== 'scanning') return;
			if (!read.ok) {
				capturePhase = CapturePhase.scanning({ hold: null, hint: read.reason });
				return;
			}

			const nowMs = yield* Clock.currentTimeMillis;
			const hold = observeKioskHold(
				capturePhase.hold,
				{
					embedding: read.embedding,
					quality: read.qualityScore,
					liveScore: read.liveScore,
					yawDeg: (read.yaw * 180) / Math.PI,
					pitchDeg: (read.pitch * 180) / Math.PI
				},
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
				rejectCapture(
					{
						icon: 'lucide:user-round-question',
						title: ctx.t('kiosk.unknown_person'),
						detail: ctx.t(
							matched._tag === 'ambiguous' ? 'kiosk.ambiguous_hint' : 'kiosk.unknown_hint'
						)
					},
					'identity_unknown'
				);
				return;
			}
			capturePhase = CapturePhase.working({ name: matched.name });
			// identified: the server stamps the time, finds their day and writes it once
			const punch = yield* Effect.result(
				ctx.run('kiosk_punch', { employee: matched.id, entity: company })
			);
			if (handles.disposed || activeSession !== handles.scanSession) return;
			if (Result.isFailure(punch))
				rejectCapture(
					{
						icon: 'lucide:circle-x',
						title: ctx.t('kiosk.refused'),
						detail: getErrorMessage(punch.failure)
					},
					'refused'
				);
			else acceptPunch(matched.name, punch.success);
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					if (handles.disposed || activeSession !== handles.scanSession) return;
					rejectCapture(
						{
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
					if (engines === handles.engines) handles.inFlight = false;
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
			handles.engines = null;
			cameraFault = null;
			engine = EngineState.warming({ progress: null });
		},
		progress: (ratio) => {
			if (engine._tag === 'warming')
				engine = EngineState.warming({ progress: Math.max(engine.progress ?? 0, ratio) });
		},
		enginesReady: (engines) => {
			handles.engines = engines;
			engine = EngineState.ready();
		},
		enginesFailed: (failure) => {
			if (failure._tag === 'FaceModelsMissing') {
				engine = EngineState.unavailable({ models: failure.models });
				narrator.say('engine_unavailable');
			} else engine = EngineState.failed({ message: getErrorMessage(failure) });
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
			handles.engines = null;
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
	<Cluster as="header" justify="between" gap="md" class="min-h-16 px-4 py-3">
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
			<Button variant="ghost" class="h-11" onclick={returnToLanding}>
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
				class="size-11"
				aria-label={voiceEnabled ? ctx.t('kiosk.voice_off') : ctx.t('kiosk.voice_on')}
			>
				<Icon name={voiceEnabled ? 'lucide:volume-2' : 'lucide:volume-x'} class="size-4" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				class="size-11"
				onclick={openSetup}
				aria-label={ctx.t('kiosk.station_settings')}
			>
				<Icon name="lucide:settings-2" class="size-4" />
			</Button>
		</Inline>
	</Cluster>
{/snippet}

{#snippet captureHeader()}
	<Cluster as="header" justify="between" gap="md" class="min-h-14 px-4 py-2.5">
		<Inline gap="sm">
			<Button variant="ghost" class="h-11" onclick={returnToLanding}>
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
		<Stack gap="none" size="fill">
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
										<label for="kiosk-company" class="text-label">
											{ctx.t('kiosk.entity')}
										</label>
										<Combobox
											id="kiosk-company"
											options={entityRows.map(({ id, name }) => ({
												value: id,
												label: name,
												icon: 'lucide:building-2'
											}))}
											value={setupEntityId}
											status={companies.loading ? 'loading' : 'idle'}
											search_placeholder={ctx.t('kiosk.search_entity_placeholder')}
											on_change={(id) => (setupEntityId = id)}
										>
											{#snippet empty()}
												<p class="px-2 py-1.5 text-sm text-muted-foreground">
													{ctx.t('kiosk.no_entities_found')}
												</p>
											{/snippet}
										</Combobox>
										{#if companies.error}
											<p role="alert" class="text-sm text-destructive">
												{companies.error.message}
											</p>
										{/if}
									</Stack>

									<Stack gap="xs" class="border-t pt-4">
										<p class="text-label">{ctx.t('kiosk.station_options')}</p>
										<label
											for="setup-voice"
											class="flex min-h-11 cursor-pointer items-start gap-2.5 py-2 text-sm"
										>
											<Checkbox
												id="setup-voice"
												class="relative top-0.5 shrink-0"
												bind:checked={voiceEnabled}
											/>
											<span>{ctx.t('kiosk.option_voice')}</span>
										</label>
										<label
											for="setup-manual"
											class="flex min-h-11 cursor-pointer items-start gap-2.5 py-2 text-sm"
										>
											<Checkbox
												id="setup-manual"
												class="relative top-0.5 shrink-0"
												bind:checked={manualEnabled}
											/>
											<span>{ctx.t('kiosk.option_manual')}</span>
										</label>
									</Stack>

									{#if setupEntityId !== null}
										<Surface tone="subtle" padding="sm" radius="control">
											<Stack gap="xs">
												<p class="text-xs font-medium text-muted-foreground">
													{ctx.t('kiosk.persistent_url_label')}
												</p>
												<Inline gap="sm" align="center" justify="between">
													<p class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
														{setupUrlPreview}
													</p>
													<Button
														variant="outline"
														class="shrink-0"
														onclick={() => setupUrlClipboard.copy()}
													>
														<Icon
															name={setupUrlClipboard.copied ? 'lucide:check' : 'lucide:copy'}
															class="size-3.5"
														/>
														{ctx.t(
															setupUrlClipboard.copied ? 'kiosk.copied_url' : 'kiosk.copy_url'
														)}
													</Button>
												</Inline>
											</Stack>
										</Surface>
									{/if}

									<Button
										size="lg"
										class="h-11 w-full"
										disabled={!setupReady}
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
						<!-- fuselage-check:allow banned-layout-class -- the card stands in the middle, and still scrolls from its top on a screen it is taller than -->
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
											<time datetime={now.toISOString()} class="text-metric">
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
												<Button variant="ghost" class="h-11 w-full" onclick={openManual}>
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
											<p class="text-sm text-muted-foreground">{ctx.t('kiosk.camera_help')}</p>
											<p class="text-xs break-words text-muted-foreground">
												{capturePhase.message}
											</p>
										</Stack>
										<Stack gap="sm" class="w-full">
											<Button class="h-11 w-full" onclick={retryCapture}>
												<Icon name="lucide:refresh-cw" class="size-4" />
												{ctx.t('kiosk.retry')}
											</Button>
											<Button variant="ghost" class="h-11 w-full" onclick={returnToLanding}>
												{ctx.t('kiosk.back_to_start')}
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
													: capturePhase._tag === 'blocked' || capturePhase._tag === 'rejected'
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
											{@const p = capturePhase.punch}
											<Stack gap="sm" class="w-full text-left" role="status" aria-live="polite">
												<Cluster justify="between" align="center" gap="sm" class="text-success">
													<Inline align="center" gap="xs">
														<Icon name="lucide:circle-check" class="size-5 shrink-0" />
														<span class="text-sm font-medium">
															{p.outcome === 'clocked_out'
																? ctx.t('kiosk.recorded_out')
																: ctx.t('kiosk.recorded_in')}
														</span>
													</Inline>
													<span class="font-mono text-sm font-medium tabular-nums">
														{punchTime(ctx.locale, p.at)}
													</span>
												</Cluster>
												<div class="border-t pt-2.5 text-sm">
													<p class="truncate font-medium">{capturePhase.name}</p>
													<p class="text-meta">
														{ctx.t('kiosk.employee_number')}:
														<span class="font-mono">{p.employee_number}</span>
													</p>
													{#if p.shift != null}
														<p class="pt-1 text-xs text-muted-foreground">
															{ctx.t('kiosk.matched_shift')}: {p.shift.label} ·
															{ctx.t('kiosk.schedule_source')}:
															{p.shift.source === 'roster'
																? ctx.t('kiosk.source_roster')
																: ctx.t('kiosk.source_shift_pattern')}
														</p>
													{/if}
												</div>
											</Stack>
											<Button class="h-11 w-full" onclick={returnToLanding}>
												{ctx.t('kiosk.done')}
											</Button>
										{:else if capturePhase._tag === 'blocked'}
											{@const b = blockedStatus(capturePhase.punch)}
											<Surface
												tone="card"
												padding="md"
												radius="control"
												class="w-full border text-left {STATUS_TONE_CLASSES.warning}"
											>
												<Inline align="start" gap="sm" role="status" aria-live="polite">
													<Icon name={b.icon} class="relative top-0.5 size-5 shrink-0" />
													<Stack gap="xs" size="fill">
														<p class="text-sm font-medium">{b.title}</p>
														<p class="truncate text-xs">
															{capturePhase.name} ·
															<span class="font-mono">{capturePhase.punch.employee_number}</span>
														</p>
														<p class="text-xs opacity-90">{b.detail}</p>
													</Stack>
												</Inline>
											</Surface>
											<Button variant="secondary" class="h-11 w-full" onclick={returnToLanding}>
												{ctx.t('kiosk.done')}
											</Button>
										{:else if capturePhase._tag === 'rejected'}
											{@const notice = capturePhase.notice}
											<Inline
												align="start"
												gap="sm"
												class="w-full text-left"
												role="status"
												aria-live="polite"
											>
												<Icon name={notice.icon} class="relative top-0.5 size-5 shrink-0" />
												<div class="min-w-0">
													<p class="text-sm font-medium">{notice.title}</p>
													<p class="pt-0.5 text-xs text-muted-foreground">{notice.detail}</p>
												</div>
											</Inline>
											<Inline gap="sm" class="w-full">
												<Button variant="secondary" class="h-11 flex-1" onclick={retryCapture}>
													<Icon name="lucide:refresh-cw" class="size-4" />
													{ctx.t('kiosk.retry')}
												</Button>
												<Button variant="ghost" class="h-11 flex-1" onclick={returnToLanding}>
													{ctx.t('kiosk.done')}
												</Button>
											</Inline>
										{:else}
											{@const status = lensStatus(capturePhase)}
											<Stack
												align="center"
												justify="center"
												gap="xs"
												class="min-h-14 w-full"
												role="status"
												aria-live="polite"
											>
												<Cluster
													align="center"
													justify="center"
													gap="xs"
													class="max-w-full rounded-2xl border px-4 py-1.5 text-center text-sm font-medium {STATUS_TONE_CLASSES[
														status.tone
													]}"
												>
													{#if status.icon === null}
														<Spinner class="size-4 shrink-0" label={status.title} />
													{:else}
														<Icon name={status.icon} class="size-4 shrink-0" />
													{/if}
													<span class="break-words">{status.title}</span>
												</Cluster>
												<p class="text-xs text-muted-foreground">{status.detail}</p>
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
					<Scroll name={ctx.t('kiosk.manual_entry')} size="fill" inset>
						{#key companyId}
							<ManualTab {ctx} {companyId} ondone={returnToLanding} />
						{/key}
					</Scroll>
				</Cover>
			{/if}
		</div>
	{/key}
</Bound>
