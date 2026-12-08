import type Human from '@vladmandic/human';
import { attach } from '@norbital-ai/ui/effect';
import { Clock, Effect, FiberSet, Result, Schedule, type Fiber, type Scope } from 'effect';
import { KIOSK_LOOP_MS } from './config.js';
import { closeCamera, openCamera, warmFaceEngine } from './face.js';
import { loadAntiSpoof, releaseAntiSpoof } from './anti_spoof.js';
import { loadArcFace, releaseArcFace } from './arcface.js';

type AntiSpoof = Effect.Success<ReturnType<typeof loadAntiSpoof>>;
type AntiSpoofFailure = Effect.Error<ReturnType<typeof loadAntiSpoof>>;
type ArcFace = Effect.Success<ReturnType<typeof loadArcFace>>;
type ArcFaceFailure = Effect.Error<ReturnType<typeof loadArcFace>>;

/**
 * Kiosk runtime lifecycle:
 * - Warms the face detector, 468-pt FaceMesh, ArcFace ResNet-50 and MiniFASNet on page mount, reporting the
 *   ArcFace download's real byte progress.
 * - Holds the camera open while the station wants it (`camera(true)`: the landing card and capture), so pressing
 *   "Record attendance" analyses a live frame at once instead of waiting for the device to start.
 * - Analyses frames only during an explicit capture (`startScan` / `stopScan`): the landing card never scans.
 */
export function createKioskSession(options: {
	readonly boot: () => void;
	readonly progress: (ratio: number) => void;
	readonly enginesReady: (
		human: Human,
		arcFace: Result.Result<ArcFace, ArcFaceFailure>,
		spoof: Result.Result<AntiSpoof, AntiSpoofFailure>
	) => void;
	readonly enginesFailed: (failure: unknown) => void;
	readonly cameraReady: (stream: MediaStream) => void;
	readonly cameraFailed: (failure: unknown) => void;
	readonly cameraStopped: () => void;
	readonly clock: (now: Date) => void;
	readonly scan: () => Effect.Effect<unknown, never, Scope.Scope>;
	readonly disposed: () => void;
}) {
	type SessionState =
		| { readonly status: 'idle' }
		| {
				readonly status: 'mounted';
				readonly token: object;
				readonly runTask: (effect: Effect.Effect<void>) => Fiber.Fiber<void, never>;
				resetFiber: Fiber.Fiber<void, never> | null;
				cameraFiber: Fiber.Fiber<void, never> | null;
				scanFiber: Fiber.Fiber<void, never> | null;
		  };

	let state: SessionState = { status: 'idle' };
	/** Whether the station wants the camera; applied on mount when asked before it. */
	let wanted = false;
	const isCurrent = (token: object) => state.status === 'mounted' && state.token === token;

	const cancelReset = () => {
		if (state.status !== 'mounted') return;
		state.resetFiber?.interruptUnsafe();
		state.resetFiber = null;
	};

	const stopScan = () => {
		if (state.status !== 'mounted') return;
		state.scanFiber?.interruptUnsafe();
		state.scanFiber = null;
	};

	const stopCamera = () => {
		if (state.status !== 'mounted') return;
		stopScan();
		state.cameraFiber?.interruptUnsafe();
		state.cameraFiber = null;
		options.cameraStopped();
	};

	const startCamera = () => {
		if (state.status !== 'mounted' || state.cameraFiber !== null) return;
		const token = state.token;
		state.cameraFiber = state.runTask(
			Effect.scoped(
				Effect.gen(function* () {
					const stream = yield* Effect.acquireRelease(
						openCamera({ ideal: 'user' }),
						(stream) => Effect.sync(() => closeCamera(stream)),
						{ interruptible: true }
					);
					if (!isCurrent(token)) return;
					options.cameraReady(stream);
					yield* Effect.never;
				})
			).pipe(
				Effect.catch((failure) =>
					Effect.sync(() => {
						if (!isCurrent(token) || state.status !== 'mounted') return;
						state.cameraFiber = null;
						options.cameraFailed(failure);
					})
				)
			)
		);
	};

	return {
		cancelReset,
		stopScan,
		/** Open or close the camera; an open camera stays open across captures. */
		camera: (on: boolean) => {
			wanted = on;
			if (on) startCamera();
			else stopCamera();
		},
		/** Close and reopen the camera, after it failed. */
		restartCamera: () => {
			stopCamera();
			if (wanted) startCamera();
		},
		/** Analyse frames until stopped; frames arrive once the camera is open. */
		startScan: () => {
			if (state.status !== 'mounted') return;
			cancelReset();
			stopScan();
			state.scanFiber = state.runTask(
				Effect.scoped(options.scan().pipe(Effect.repeat(Schedule.spaced(KIOSK_LOOP_MS)))).pipe(
					Effect.asVoid
				)
			);
		},
		resumeAfter: (delay: number, resume: () => void) => {
			if (state.status !== 'mounted') return;
			cancelReset();
			state.resetFiber = state.runTask(
				Effect.sleep(delay).pipe(Effect.andThen(Effect.sync(resume)))
			);
		},
		attach: attach<HTMLElement>(() => {
			const token = {};
			return Effect.gen(function* () {
				cancelReset();
				stopCamera();
				options.boot();
				const runTask = yield* FiberSet.makeRuntime<never, void, never>();
				state = {
					status: 'mounted',
					token,
					runTask,
					resetFiber: null,
					cameraFiber: null,
					scanFiber: null
				};
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						if (!isCurrent(token)) return;
						cancelReset();
						stopCamera();
						state = { status: 'idle' };
						options.disposed();
					})
				);
				if (wanted) startCamera();
				yield* Effect.forkScoped(
					Effect.gen(function* () {
						const now = new Date(yield* Clock.currentTimeMillis);
						if (isCurrent(token)) options.clock(now);
					}).pipe(Effect.repeat(Schedule.spaced('1 second')))
				);
				yield* Effect.scoped(
					Effect.gen(function* () {
						const { human, arcFace, spoof } = yield* Effect.all(
							{
								human: Effect.acquireRelease(
									warmFaceEngine(),
									(human) => Effect.sync(() => human.reset()),
									{ interruptible: true }
								),
								arcFace: Effect.result(
									Effect.acquireRelease(
										loadArcFace((ratio) => {
											if (isCurrent(token)) options.progress(ratio);
										}),
										releaseArcFace,
										{ interruptible: true }
									)
								),
								spoof: Effect.result(
									Effect.acquireRelease(loadAntiSpoof(), releaseAntiSpoof, { interruptible: true })
								)
							},
							{ concurrency: 'unbounded' }
						);
						if (!isCurrent(token)) return;
						options.enginesReady(human, arcFace, spoof);
						yield* Effect.never;
					})
				).pipe(
					Effect.catch((failure) =>
						Effect.sync(() => {
							if (isCurrent(token)) options.enginesFailed(failure);
						})
					)
				);
				yield* Effect.never;
			});
		})
	};
}
