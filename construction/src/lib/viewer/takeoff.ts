import type { Id } from '@norbital-ai/fuselage';
import type { PageContext, PageContextFor } from '@norbital-ai/fuselage/page';
import { Effect, Result, Schema } from 'effect';
import { resolveBimConfig } from '../../service/bim_config/+service.js';
import { remapTaskExpressIdsFromGlobalIds } from '../../service/bim_reclassify/+service.js';
import {
	parseExtractedBimModel,
	type BimCleanupReport,
	type BimConfig,
	type ExtractedBimModel
} from '../../service/bim_schema/+service.js';
import {
	assembleUploadedTakeoff,
	pickWorkspaceBimSettings
} from '../../service/bim_takeoff/+service.js';
import takeoffWorkerUrl from '../../data/model/projects/takeoff.worker.ts?worker&url';
import { measureAndPicture, type BimGeometryProgress } from './geometry-pass.js';
import { fetchEffect, messageOf, moduleWorkerSource } from './types.js';

type BimStreamProgress = {
	readonly phase: 'streaming';
	readonly percent: number;
	readonly bytesRead: number;
	readonly totalBytes: number;
	readonly rawAssets: number;
};
export type BimTakeoffProgress = BimStreamProgress | BimGeometryProgress;

type BimStreamResult = {
	readonly extracted: ExtractedBimModel;
	readonly pictures: ReadonlyMap<string, Blob>;
	readonly duplicates: number;
	readonly cleanup?: BimCleanupReport;
	readonly durationMs: number;
	readonly statementsScanned: number;
	readonly visualCapturedCount: number;
};

class BimStreamError extends Schema.TaggedError<BimStreamError>()('BimStreamError', {
	message: Schema.String
}) {}

const ExtractedBimModelSchema = Schema.declare(
	(u): u is ExtractedBimModel => parseExtractedBimModel(u) !== null
);

const WorkerMessageSchema = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('progress'),
		percent: Schema.Number,
		bytesRead: Schema.Number,
		totalBytes: Schema.Number,
		rawAssets: Schema.Number
	}),
	Schema.Struct({
		type: Schema.Literal('success'),
		extracted: ExtractedBimModelSchema,
		durationMs: Schema.Number,
		statementsScanned: Schema.Number
	}),
	Schema.Struct({ type: Schema.Literal('error'), error: Schema.String })
]);

const createTakeoffWorker = Effect.gen(function* () {
	const workerUrl = new URL(takeoffWorkerUrl, import.meta.url);
	const response = yield* fetchEffect(workerUrl.href, 'load-ifc-takeoff-worker').pipe(
		Effect.mapError((cause) => new BimStreamError({ message: messageOf(cause) }))
	);
	const scriptText = yield* Effect.tryPromise({
		try: () => response.text(),
		catch: (cause) => new BimStreamError({ message: messageOf(cause) })
	});
	const blobUrl = yield* Effect.acquireRelease(
		Effect.sync(() =>
			URL.createObjectURL(
				new Blob([moduleWorkerSource(scriptText, workerUrl)], { type: 'text/javascript' })
			)
		),
		(url) => Effect.sync(() => URL.revokeObjectURL(url))
	);
	return yield* Effect.try({
		try: () => new Worker(blobUrl, { name: 'norbital-ifc-takeoff', type: 'module' }),
		catch: (cause) => new BimStreamError({ message: messageOf(cause) })
	});
});

function runWorkerRequest(
	worker: Worker,
	request:
		| { readonly type: 'extract-file'; readonly file: File; readonly config: BimConfig }
		| { readonly type: 'extract-url'; readonly url: string; readonly config: BimConfig },
	onProgress?: (progress: BimTakeoffProgress) => void
) {
	return Effect.callback<
		{
			readonly extracted: ExtractedBimModel;
			readonly durationMs: number;
			readonly statementsScanned: number;
		},
		BimStreamError
	>((send) => {
		worker.onmessage = (event: MessageEvent<unknown>) => {
			const decoded = Schema.decodeUnknownOption(WorkerMessageSchema)(event.data);
			if (decoded._tag === 'None') return;
			const msg = decoded.value;
			if (msg.type === 'progress') {
				onProgress?.({
					phase: 'streaming',
					percent: msg.percent,
					bytesRead: msg.bytesRead,
					totalBytes: msg.totalBytes,
					rawAssets: msg.rawAssets
				});
			} else if (msg.type === 'success') {
				send(
					Effect.succeed({
						extracted: msg.extracted,
						durationMs: msg.durationMs,
						statementsScanned: msg.statementsScanned
					})
				);
			} else {
				send(Effect.fail(new BimStreamError({ message: msg.error })));
			}
		};
		worker.onerror = (event: ErrorEvent) =>
			send(
				Effect.fail(
					new BimStreamError({ message: event.message || 'IFC streaming worker failed.' })
				)
			);
		worker.onmessageerror = () =>
			send(Effect.fail(new BimStreamError({ message: 'IFC streaming worker message error.' })));
		const posted = Result.try(() => worker.postMessage(request));
		if (Result.isFailure(posted))
			send(Effect.fail(new BimStreamError({ message: messageOf(posted.failure) })));
		return Effect.sync(() => {
			worker.onmessage = null;
			worker.onerror = null;
			worker.onmessageerror = null;
		});
	});
}

/** The workspace's BIM settings (`default`, else the first row; none configured → the defaults). A failed read fails the takeoff. */
function loadWorkspaceBimConfig(
	ctx: Pick<PageContextFor<{ query: { bim_settings: 'default' } }>, 'query'>
): Effect.Effect<BimConfig, BimStreamError> {
	return ctx.query
		.bim_settings({
			name: 'default',
			limit: 10
		})
		.pipe(
			Effect.map((res) => resolveBimConfig(pickWorkspaceBimSettings(res.rows))),
			Effect.mapError(
				(error) =>
					new BimStreamError({ message: `BIM settings could not be read: ${messageOf(error)}` })
			)
		);
}

export const takeoffProgressText = (t: PageContext['t'], progress: BimTakeoffProgress): string =>
	progress.phase === 'streaming'
		? t('bim_costing.streaming_progress', { percent: progress.percent, assets: progress.rawAssets })
		: progress.phase === 'measuring'
			? t('bim_costing.measuring_progress', { done: progress.done, total: progress.total })
			: t('bim_costing.snapshots_progress', {
					done: progress.done,
					total: progress.total,
					captured: progress.captured
				});

export const storeProjectTakeoff = (
	ctx: Pick<
		PageContextFor<{
			query: {
				bim_settings: 'default';
				asset_mappings: 'memory';
				projects: 'row';
				tasks: 'elements';
			};
			update: {
				projects: ['bim_takeoff', 'bim_takeoff_views'];
				tasks: ['bim_express_ids'];
			};
		}>,
		'upload' | 'query' | 'update' | 'transaction'
	>,
	project: Id<'projects'>,
	source: File | string,
	onProgress?: (progress: BimTakeoffProgress) => void
) =>
	Effect.gen(function* () {
		const config = yield* loadWorkspaceBimConfig(ctx);
		const resolveKnownSignatures = (
			signatures: readonly string[]
		): Effect.Effect<ReadonlySet<string>, BimStreamError> =>
			signatures.length === 0
				? Effect.succeed(new Set<string>())
				: ctx.query
						.asset_mappings({
							name: 'memory',
							where: { signature: { in: [...signatures] }, picture: { is_null: false } },
							limit: signatures.length,
							omit: ['picture', 'item_id']
						})
						.pipe(
							Effect.map((res) => new Set(res.rows.map((r) => r.signature))),
							Effect.mapError(
								(error) =>
									new BimStreamError({
										message: `Pictured asset types could not be read: ${messageOf(error)}`
									})
							)
						);

		const resolvedSource: File | string =
			typeof source === 'string' ? new URL(source, window.location.href).href : source;
		const req =
			typeof resolvedSource === 'string'
				? ({ type: 'extract-url' as const, url: resolvedSource, config } as const)
				: ({ type: 'extract-file' as const, file: resolvedSource, config } as const);

		const streamed = yield* Effect.acquireUseRelease(
			createTakeoffWorker,
			(worker) => runWorkerRequest(worker, req, onProgress),
			(worker) => Effect.sync(() => worker.terminate())
		).pipe(Effect.scoped);

		const started = performance.now();
		const measured = yield* measureAndPicture(resolvedSource, streamed.extracted, {
			config,
			resolveKnownSignatures,
			...(onProgress ? { onProgress } : {})
		}).pipe(Effect.mapError((cause) => new BimStreamError({ message: messageOf(cause) })));
		const taken: BimStreamResult = {
			extracted: measured.extracted,
			pictures: measured.pictures,
			duplicates: measured.duplicates,
			...(measured.cleanup ? { cleanup: measured.cleanup } : {}),
			durationMs: Math.round(streamed.durationMs + (performance.now() - started)),
			statementsScanned: streamed.statementsScanned,
			visualCapturedCount: measured.pictures.size
		};

		const views = yield* Effect.forEach(
			[...taken.pictures],
			([archetype, picture]) =>
				ctx
					.upload(
						Object.assign(picture, { name: `${archetype}.jpg` }),
						'projects.bim_takeoff_views'
					)
					.pipe(Effect.map((ref) => [archetype, ref] as const)),
			{ concurrency: 6 }
		);
		const fileOf = new Map(views.map(([archetype, ref]) => [archetype, ref.id] as const));
		const extracted = assembleUploadedTakeoff(taken.extracted, measured.overviews, fileOf);
		const ref = yield* ctx.upload(
			Object.assign(new Blob([JSON.stringify(extracted)], { type: 'application/json' }), {
				name: 'bim-takeoff.json'
			}),
			'projects.bim_takeoff'
		);
		// The tasks bound by GlobalId follow the new takeoff's express ids in the same commit as the takeoff itself.
		const current = yield* Effect.all(
			{
				projects: ctx.query.projects({ name: 'row', where: { id: { eq: project } }, limit: 1 }),
				// unlimited: past 10,000 bound tasks the read fails rather than leaving some unmapped
				tasks: ctx.query.tasks({
					name: 'elements',
					where: {
						project_id: { eq: project },
						kind: { eq: 'bim' },
						bim_global_ids: { is_null: false }
					}
				})
			},
			{ concurrency: 'unbounded' }
		);
		const row = current.projects.rows[0];
		if (row === undefined) {
			return yield* Effect.fail(
				new BimStreamError({ message: `Target project ${project} could not be read.` })
			);
		}
		const remaps = remapTaskExpressIdsFromGlobalIds(
			current.tasks.rows,
			extracted.element_global_ids
		);
		yield* ctx.transaction([
			ctx.update.projects([
				{
					target: { id: row.id, revision: row.revision },
					set: { bim_takeoff: ref, bim_takeoff_views: views.map(([, view]) => view) }
				}
			]),
			...(remaps.length > 0
				? [
						ctx.update.tasks(
							remaps.map((r) => ({
								target: { id: r.id, revision: r.revision },
								set: { bim_express_ids: r.bim_express_ids }
							}))
						)
					]
				: [])
		]);
		return taken;
	});
