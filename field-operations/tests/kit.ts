import { createHash } from 'node:crypto';
import { PlainDate, type CreateInput, type Id } from '@norbital-ai/fuselage';
import { Ai, Files, Port, type Json } from '@norbital-ai/fuselage/engine';
import { Unavailable } from '@norbital-ai/fuselage/errors';
import {
	committed,
	TestWorkspace,
	type Caller,
	type Kit,
	type TestOptions,
	type TestPorts
} from '@norbital-ai/fuselage-cli/test';
import { workspace as acquireWorkspace } from './test-runtime.js';
import { Effect, Layer, Schema, Stream } from 'effect';
/** The template root: `fuselage test` runs from it. */
const root = `${process.cwd()}/`;
export const CONTROLLER = ['field_ops_controller'];
export const CONTRACTOR = ['field_ops_contractor'];
type Options<P extends TestPorts> = Omit<Extract<TestOptions<P>, { root: string }>, 'root'>;
/** The host every fixture runs on: one model class, and a deterministic scene vector per input. */
export const scriptedAi = (verdict: () => Json | Error) =>
	Layer.succeed(Ai, {
		ask: () => Port.unavailable('ai'),
		maxChoices: undefined,
		models: ['default'],
		catalog: Port.unavailable('ai'),
		deciders: Port.unavailable('ai'),
		infer: () =>
			Stream.suspend(() => {
				const v = verdict();
				return v instanceof Error
					? Stream.fail(new Unavailable({ facility: 'ai', reason: v.message }))
					: Stream.make({
							_tag: 'Response' as const,
							response: {
								content: v,
								tool_calls: [],
								finish: 'stop' as const,
								usage: { input: 0, output: 0, cost: 0 }
							}
						});
			}),
		embed: (inputs, _model, dimensions = 256) =>
			Effect.succeed(
				inputs.map(() => Array.from({ length: dimensions }, (_, index) => (index === 0 ? 1 : 0)))
			)
	});
export const TestAi = scriptedAi(() => new Error('the test host scripts no inference'));
/** The host's file store in memory, beside the test AI: for a fixture that files photos. */
export const filesAndAi = () => {
	const blobs = new Map<string, Uint8Array>();
	return Layer.mergeAll(
		TestAi,
		Layer.succeed(Files, {
			put: (bytes, meta) =>
				Effect.sync(() => {
					const key = crypto.randomUUID();
					blobs.set(key, bytes);
					return {
						key,
						bytes: bytes.byteLength,
						mime: meta.mime,
						sha256: createHash('sha256').update(bytes).digest('hex')
					};
				}),
			get: (key) =>
				Effect.suspend(() => {
					const bytes = blobs.get(key);
					return bytes === undefined
						? Port.unavailable('files', `Missing fixture blob ${key}`)
						: Effect.succeed(bytes);
				}),
			url: (key) => Effect.succeed(`memory://${key}`),
			remove: (key) =>
				Effect.sync(() => {
					blobs.delete(key);
				}),
			download: () => Port.unavailable('files', 'fixtures download nothing')
		})
	);
};
/** A photo uploaded and filed under `job` by `as`, or the act's refusal. */
export const filePhoto = Effect.fnUntraced(function* (as: Caller, job: Id<'job_assignments'>) {
	const up = yield* as.upload('photo_evidence.photo', {
		name: 'IMG_0001.jpg',
		mime: 'image/jpeg',
		bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
	});
	if (up.kind !== 'committed') throw new Error(JSON.stringify(up));
	return yield* as.act({ 'photo_evidence.create': [{ job_assignment_id: job, photo: up.output }] });
});
export const workspace = <P extends TestPorts = never>(options: Options<P> = {}) => {
	const { ports, fakes, ...rest } = options;
	return ports === undefined && fakes === undefined
		? acquireWorkspace({ root, seed: 'none', ...rest, ports: TestAi })
		: acquireWorkspace({ root, seed: 'none', ...options });
};
/** One workspace a whole file shares through `layer(...)`: its tests read it with `yield* TestWorkspace`. */
export const shared = <P extends TestPorts = never>(options: Options<P> = {}) => {
	const { ports, fakes, ...rest } = options;
	return ports === undefined && fakes === undefined
		? TestWorkspace.layer({ root, seed: 'none', ...rest, ports: TestAi })
		: TestWorkspace.layer({ root, seed: 'none', ...options });
};
export type T = Kit;
let postal = 500000;
/** A site (at a fresh postal code) and a pending job on it, as a controller files them. */
export const siteWithJob = Effect.fnUntraced(function* (
	t: T,
	over: Partial<CreateInput<'job_assignments'>> = {}
) {
	const as = yield* t.as(t.member(CONTROLLER));
	const site = committed(
		yield* as.act({
			'sites.create': [
				{
					location: { lat: 1.34, lng: 103.77 },
					address: `12 Sample Avenue, Singapore ${++postal}`
				}
			]
		})
	).of('sites').id;
	const job = committed(
		yield* as.act({
			'job_assignments.create': [
				{
					site_id: site,
					title: 'Installation — Sample Avenue',
					scheduled_for: PlainDate.make('2026-09-25'),
					description: 'Grab bars',
					...over
				}
			]
		})
	).of('job_assignments').id;
	return { site, job };
});
export const rows = Effect.fnUntraced(function* (t: T, text: string, params: Json[] = []) {
	const [result] = yield* t.db.read([{ text, params }]);
	if (result === undefined) throw new Error('Missing SQL result');
	return result.rows;
});
/** Advance the native queue and inspect this run's recorded completion, without pretending its start was its result. */
export const completedRun = Effect.fnUntraced(function* (t: T, id: string) {
	// this run's failure is the completion read below; any other run's fails the test
	yield* t.run_due().pipe(
		Effect.catchIf(
			({ runs }) => runs.every((run) => run.id === id),
			() => Effect.void
		)
	);
	const [run] = yield* rows(t, 'SELECT state, output, error FROM sys_run WHERE id = $1', [id]);
	return Schema.decodeUnknownSync(
		Schema.Struct({
			state: Schema.String,
			output: Schema.Json,
			error: Schema.NullOr(
				Schema.Struct({ code: Schema.String, message: Schema.optionalKey(Schema.String) })
			)
		})
	)(run);
});
/** A real member (a `sys_user` row) holding `policies`, with a WhatsApp number when given. */
export const person = Effect.fnUntraced(function* (
	t: T,
	policies: readonly string[],
	phone: string | null = null
) {
	const id = crypto.randomUUID();
	yield* t.db.write({
		text: `INSERT INTO sys_user (id, email, name, kind, admin, phone) VALUES ($1, $2, $3, 'staff', false, $4)`,
		params: [id, `${id}@field.test`, `Person ${id.slice(0, 4)}`, phone]
	});
	return t.member(policies, { id });
});
