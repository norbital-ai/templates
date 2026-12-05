import type Human from '@vladmandic/human';
import { attach } from '@norbital-ai/ui/effect';
import { Clock, Effect, FiberSet, Result, Schedule, type Fiber, type Scope } from 'effect';
import { KIOSK_LOOP_MS } from './config.js';
import { closeCamera, openCamera, warmFaceEngine } from './face.js';
import { loadAntiSpoof, releaseAntiSpoof } from './anti_spoof.js';

type AntiSpoof = Effect.Success<ReturnType<typeof loadAntiSpoof>>;
type AntiSpoofFailure = Effect.Error<ReturnType<typeof loadAntiSpoof>>;
export function createKioskSession(options: {
	readonly boot: () => void;
	readonly ready: (
		stream: MediaStream,
		human: Human,
		spoof: Result.Result<AntiSpoof, AntiSpoofFailure>
	) => void;
	readonly clock: (now: Date) => void;
	readonly scan: () => Effect.Effect<unknown, never, Scope.Scope>;
	readonly failed: (failure: unknown) => void;
	readonly disposed: () => void;
}) {
	type SessionState =
		| { readonly status: 'idle' }
		| {
				readonly status: 'mounted';
				readonly token: object;
				readonly runReset: (effect: Effect.Effect<void>) => Fiber.Fiber<void, never>;
				resetFiber: Fiber.Fiber<void, never> | null;
		  };
	let state: SessionState = { status: 'idle' };
	const isCurrent = (token: object) => state.status === 'mounted' && state.token === token;
	const cancelReset = () => {
		if (state.status !== 'mounted') return;
		state.resetFiber?.interruptUnsafe();
		state.resetFiber = null;
	};
	return {
		cancelReset,
		resumeAfter: (delay: number, resume: () => void) => {
			if (state.status !== 'mounted') return;
			cancelReset();
			state.resetFiber = state.runReset(
				Effect.sleep(delay).pipe(Effect.andThen(Effect.sync(resume)))
			);
		},
		attach: attach<HTMLElement>(() => {
			const token = {};
			return Effect.gen(function* () {
				cancelReset();
				options.boot();
				const runReset = yield* FiberSet.makeRuntime<never, void, never>();
				state = { status: 'mounted', token, runReset, resetFiber: null };
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						if (!isCurrent(token)) return;
						cancelReset();
						state = { status: 'idle' };
						options.disposed();
					})
				);
				yield* Effect.forkScoped(
					Effect.gen(function* () {
						const now = new Date(yield* Clock.currentTimeMillis);
						if (isCurrent(token)) options.clock(now);
					}).pipe(Effect.repeat(Schedule.spaced('1 second')))
				);
				yield* Effect.scoped(
					Effect.gen(function* () {
						const stream = yield* Effect.acquireRelease(
							openCamera({ ideal: 'user' }),
							(stream) => Effect.sync(() => closeCamera(stream)),
							{ interruptible: true }
						);
						const { human, spoof } = yield* Effect.all(
							{
								human: Effect.acquireRelease(
									warmFaceEngine(false),
									(human) => Effect.sync(() => human.reset()),
									{ interruptible: true }
								),
								spoof: Effect.result(
									Effect.acquireRelease(loadAntiSpoof(), releaseAntiSpoof, { interruptible: true })
								)
							},
							{ concurrency: 'unbounded' }
						);
						if (!isCurrent(token)) return;
						options.ready(stream, human, spoof);
						yield* options.scan().pipe(Effect.repeat(Schedule.spaced(KIOSK_LOOP_MS)));
					})
				).pipe(
					Effect.catch((failure) =>
						Effect.sync(() => {
							if (isCurrent(token)) options.failed(failure);
						})
					)
				);
				yield* Effect.never;
			});
		})
	};
}
