import { fileURLToPath } from 'node:url';
import { Effect, Layer, Predicate, Schema, Stream } from 'effect';
import { id_of, type Id, type Json, type ModelName } from '@norbital-ai/fuselage';
import { Ai, Convert, Port, type AiRequest, type AiResponse } from '@norbital-ai/fuselage/engine';
import { FacilityFailure, type Unavailable } from '@norbital-ai/fuselage/errors';
import {
	respond_system_1,
	type Caller,
	type Kit,
	type WriteAnswer
} from '@norbital-ai/fuselage-cli/test';
import { READER } from '../src/lib/reading.js';

export const root = fileURLToPath(new URL('..', import.meta.url));
const typeId = Schema.decodeUnknownSync(id_of('document_types'));
export const CLAIM = typeId('019c0005-0001-7000-8000-00000000000a');
export const UNFINISHED = typeId('019c0005-0001-7000-8000-00000000000b');

export const response = (content: Json, tool_calls: AiResponse['tool_calls'] = []) => ({
	_tag: 'Response' as const,
	response: {
		content,
		tool_calls,
		finish: tool_calls.length === 0 ? ('stop' as const) : ('tool' as const),
		usage: { input: 1, output: 1 }
	}
});

const answersCall = ({ role, content }: AiRequest['messages'][number]) =>
	role === 'tool' && Predicate.hasProperty(content, 'id') && content.id === 'call';

export const reader = () => {
	const asked: AiRequest[] = [];
	let next: () => Stream.Stream<ReturnType<typeof response>, FacilityFailure | Unavailable> = () =>
		Stream.succeed(response(null));
	return {
		asked,
		answers: (content: Json) => {
			next = () => Stream.succeed(response(content));
		},
		fails: (failure: FacilityFailure | Unavailable) => {
			next = () => Stream.fail(failure);
		},
		ask: (request: AiRequest) => {
			if (request.system?.startsWith(READER)) {
				return Stream.suspend(() => {
					asked.push(request);
					return next();
				});
			}
			return Stream.unwrap(
				Effect.gen(function* () {
					const messages = request.messages.map(({ content }) => String(content));
					const at = messages.findLastIndex((text) => /\bcreate \[/.test(text));
					const text = messages[at] ?? '';
					const [, rows] = /\bcreate (\[.*\])$/m.exec(text) ?? [];
					const [, file] = /^\[attachment: .*\] id (\S+)$/m.exec(text) ?? [];
					if (rows === undefined || request.messages.slice(at).some(answersCall))
						return Stream.succeed(response('done'));
					const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
						rows.replace('$FILE', file ?? '')
					).pipe(
						Effect.mapError(
							(error) => new FacilityFailure({ kind: 'invalid', message: error.message })
						)
					);
					return Stream.succeed(
						response('', [
							{
								id: 'call',
								name: 'run_js',
								input: { code: `return await ctx.create.documents(${JSON.stringify(decoded)});` }
							}
						])
					);
				})
			);
		}
	};
};

export const aiPort = (infer: Ai['Service']['infer']) =>
	Layer.succeed(Ai, {
		ask: respond_system_1,
		maxChoices: undefined,
		models: ['default'],
		catalog: Effect.succeed({
			models: [{ id: 'default', label: 'Default' }],
			default: 'default'
		}),
		deciders: Port.unavailable('ai.deciders'),
		embed: () => Port.unavailable('ai.embed'),
		infer
	});

const PIXEL = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4x8AAAAASUVORK5CYII='
	),
	(c) => c.charCodeAt(0)
);
const stats = (pages: number) => ({ stats: { pages, bytes: 1, cpuMs: 0, wallMs: 1 } });

export const converter = () => {
	const converted: { readonly to: string; readonly html: string }[] = [];
	const ingested: string[] = [];
	const port = Layer.succeed(Convert, {
		targets: ['pdf', 'docx'],
		convert: (source, to) =>
			Effect.sync(() => {
				const html = 'html' in source ? source.html : '';
				converted.push({ to, html });
				return new TextEncoder().encode(html);
			}),
		ingest: (file, options) =>
			Effect.sync(() => {
				ingested.push(file.name);
				if (file.name.startsWith('broken'))
					return { unsupported: `${file.name} is password-protected` };
				if (file.mime === 'text/csv')
					return {
						kind: 'data' as const,
						json: {
							sheets: [{ name: 'items', columns: ['Item', 'Price'], rows: [['A-1', 9]] }]
						},
						images: [],
						meta: stats(1)
					};
				if (file.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
					return {
						kind: 'data' as const,
						json: {
							sheets: [{ name: 'Prices', columns: ['Code', 'Price'], rows: [['A-1', 9]] }]
						},
						images: [],
						meta: stats(1)
					};
				if (file.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
					return {
						kind: 'document' as const,
						html: '<p>Claim C-7 Word copy</p>',
						images: [],
						meta: stats(1)
					};
				return {
					kind: 'document' as const,
					html:
						options.page === undefined
							? '<section data-page="1">\n<p>Claim C-7, total 120</p>\n</section>\n<section data-page="2">\n<p>Signature section</p>\n</section>'
							: '<p><img src="page.png"></p>',
					images:
						options.page === undefined
							? []
							: [{ name: 'page.png', mime: 'image/png', bytes: PIXEL }],
					meta: stats(2)
				};
			})
	});
	return { converted, ingested, port };
};

export const claim = (
	values: Json = {
		claim: { number: 'C-7', total: 120, limit: 200 },
		items: [{ code: 'A-1', price: 9 }]
	}
): Json => ({
	values,
	places: [
		{
			path: 'claim.number',
			file: 1,
			page: 1,
			quote: 'C-7',
			box: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 }
		},
		{ path: 'claim.total', file: 1, page: 1, quote: 'total 120' },
		{ path: 'claim.nothing', file: 1, page: 1, quote: 'no such value' }
	],
	answers: [
		{
			name: 'Signed',
			answer: 'yes',
			finding: 'Signed below.',
			file: 1,
			page: 2,
			quote: 'signed',
			box: { x: 0.1, y: 0.7, w: 0.3, h: 0.1 }
		}
	]
});

export const uploaded = Effect.fnUntraced(function* (
	who: Caller,
	name: string,
	mime = 'application/pdf',
	body?: string
) {
	const upload = yield* who.upload('source_files.file', {
		name,
		mime,
		bytes: new TextEncoder().encode(body ?? name)
	});
	if (upload.kind !== 'committed') return yield* Effect.die(new Error(upload.kind));
	return upload.output;
});

export const created = Effect.fnUntraced(function* <C extends ModelName>(
	outcome: WriteAnswer,
	model: C
) {
	if (outcome.kind !== 'committed') return yield* Effect.die(new Error(outcome.kind));
	const row = outcome.records.find((record) => record.model === model);
	if (row === undefined) return yield* Effect.die(new Error(`no ${model} was created`));
	return { id: yield* Schema.decodeUnknownEffect(id_of(model))(row.id), revision: row.revision };
});

const Document = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: id_of('documents'),
			revision: Schema.Int,
			title: Schema.NullOr(Schema.String),
			status: Schema.String,
			read_error: Schema.NullOr(Schema.String),
			extracted: Schema.Unknown,
			corrections: Schema.NullOr(
				Schema.Array(Schema.Struct({ path: Schema.String, value: Schema.Json }))
			),
			places: Schema.NullOr(
				Schema.Array(
					Schema.Struct({
						path: Schema.String,
						file: Schema.String,
						page: Schema.Int,
						quote: Schema.optionalKey(Schema.String),
						box: Schema.optionalKey(
							Schema.Struct({
								x: Schema.Number,
								y: Schema.Number,
								w: Schema.Number,
								h: Schema.Number
							})
						),
						by: Schema.Literals(['reader', 'person'])
					})
				)
			),
			checks: Schema.NullOr(
				Schema.Array(
					Schema.StructWithRest(Schema.Struct({ name: Schema.String, status: Schema.String }), [
						Schema.Record(Schema.String, Schema.Unknown)
					])
				)
			),
			issues: Schema.Int,
			reviewed_by: Schema.NullOr(Schema.String)
		})
	)
});
export const documentOf = Effect.fnUntraced(function* (who: Caller, id: Id<'documents'>) {
	const answer = yield* who.query.documents({ name: 'row', where: { id: { eq: id } }, limit: 1 });
	const [row] = (yield* Schema.decodeUnknownEffect(Document)(answer)).rows;
	if (row === undefined) return yield* Effect.die(new Error('no such document'));
	return row;
});

export const problems = (document: Effect.Success<ReturnType<typeof documentOf>>) =>
	Object.fromEntries(
		(document.checks ?? []).flatMap((check) =>
			check.status === 'pass' ? [] : [[check.name, [check.status, check['problem']]]]
		)
	);

export const added = Effect.fnUntraced(function* (t: Kit, who: Caller, ...names: string[]) {
	const files = yield* Effect.forEach(names, (name) => uploaded(who, name));
	const { id } = yield* created(
		yield* who.create.documents([
			{
				document_type_id: CLAIM,
				sources: files.map((file, index) => ({ title: names[index] ?? '', file }))
			}
		]),
		'documents'
	);
	t.clock.advance('2s');
	yield* t.run_due();
	return id;
});
