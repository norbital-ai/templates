/** A file sent to an envoy becomes a document, and is read. */
import { expect, it } from '@effect/vitest';
import { id_of } from '@norbital-ai/fuselage';
import { Context, Effect, Layer, Predicate, Schema, Stream } from 'effect';
import { Ai, Port, type AiRequest, type DecisionResult } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { READER } from '../src/lib/reading.js';
import { claim, CLAIM, converter, created, documentOf, response, root } from './support.js';

const ID = Schema.decodeUnknownSync(id_of('documents'))('019c0006-0001-7000-8000-00000000000a');
const PHONE = '6590000000';
const PDF = new TextEncoder().encode('%PDF-1.4 claim');

const answersCall = ({ role, content }: AiRequest['messages'][number]) =>
	role === 'tool' && Predicate.hasProperty(content, 'id') && content.id === 'call';

/** Norbius, making the writes a message spells out (`act <json>`, `$FILE` the file with it); the reader reads a claim. */
const infer = (request: AiRequest) =>
	Stream.unwrap(
		Effect.gen(function* () {
			if (request.system?.startsWith(READER)) return Stream.succeed(response(claim()));
			const asked = request.messages.map(({ content }) => String(content));
			const at = asked.findLastIndex((text) => /\bact \{/.test(text));
			const text = asked[at] ?? '';
			const [, acts] = /\bact (\{.*\})$/m.exec(text) ?? [];
			const [, file] = /^\[attachment: .*\] id (\S+)$/m.exec(text) ?? [];
			// the file is opened by a call of its own before this one
			if (acts === undefined || request.messages.slice(at).some(answersCall))
				return Stream.succeed(response('done'));
			const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
				acts.replace('$FILE', file ?? '')
			).pipe(
				Effect.mapError((error) => new FacilityFailure({ kind: 'invalid', message: error.message }))
			);
			return Stream.succeed(
				response('', [
					{
						id: 'call',
						name: 'run_js',
						input: { code: `return await tools.act(${JSON.stringify({ acts: decoded })});` }
					}
				])
			);
		})
	);
const ai = Layer.succeed(Ai, {
	// nothing is asked of System 1 but what to make of a message: answer it
	ask: (request) =>
		Effect.sync(() => {
			const answers: Record<string, DecisionResult['answers'][string]> = {};
			for (const [id, question] of Object.entries(request.questions))
				answers[id] =
					question.type === 'choice'
						? { type: 'choice', choice: 'ignore', confidence: 1, probabilities: {} }
						: question.type === 'score'
							? { type: 'score', score: 0, level: 0, confidence: 1, probabilities: {}, legend: {} }
							: { type: 'noul', noul: 0 };
			return { cost_usd: 0, provider: 'test', answers };
		}),
	maxChoices: undefined,
	models: ['default'],
	catalog: Port.unavailable('ai.catalog'),
	deciders: Port.unavailable('ai.deciders'),
	embed: () => Port.unavailable('ai.embed'),
	infer
});

it.live('a file sent to the envoy becomes a document, and is read', () =>
	Effect.gen(function* () {
		const services = yield* Layer.build(
			TestWorkspace.layer({ root, ports: Layer.mergeAll(ai, converter().port) })
		);
		const t = Context.get(services, TestWorkspace);
		yield* t.db.write({
			text: "INSERT INTO sys_user (id, email, name, kind, admin, team, phone) VALUES ('op1', 'op1@example.test', 'Operator', 'staff', false, 'processing', $1)",
			params: [PHONE]
		});
		const admin = yield* t.as(t.admin);
		const desk = yield* created(
			yield* admin.act({
				'sys_envoy.create': [
					{
						name: 'Intake desk',
						audience: 'private',
						policies: ['intake'],
						task: 'Add a document for each set of files someone sends.',
						delegation: 'disabled',
						triage: true,
						group_messages: 'mention_or_reply',
						dm: 'union'
					}
				]
			}),
			'sys_envoy'
		);
		const chat = yield* created(
			yield* admin.act({
				'sys_integration.create': [{ integration: 'whatsapp', name: 'Intake' }]
			}),
			'sys_integration'
		);
		yield* admin.act({
			'sys_envoy_channel.create': [{ envoy: desk.id, integration: chat.id }]
		});

		const jid = `${PHONE}@s.whatsapp.net`;
		yield* t.receive(
			chat.id,
			{
				id: 'M1',
				thread: jid,
				sent_at: t.clock.now(),
				from: { handle: jid, name: 'Operator' },
				group: false,
				text: `act ${JSON.stringify({
					'documents.create': [
						{
							id: ID,
							document_type_id: CLAIM,
							sources: [
								{
									title: 'claim.pdf',
									file: { id: '$FILE', name: 'claim.pdf', mime: 'application/pdf' }
								}
							]
						}
					]
				})}`,
				invocation: 'direct',
				attachments: [{ name: 'claim.pdf', mime: 'application/pdf', bytes: PDF.byteLength, bin: 0 }]
			},
			{ bins: [PDF] }
		);
		yield* t.run_due();
		yield* t.settled();
		t.clock.advance('2s');
		yield* t.run_due();
		yield* t.settled();
		yield* t.run_due();

		expect(yield* documentOf(admin, ID)).toMatchObject({ status: 'needs_review', title: 'C-7' });
	}).pipe(Effect.scoped)
);
