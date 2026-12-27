import { expect, it } from '@effect/vitest';
import { Ai, DecisionResult, type AiRequest } from '@norbital-ai/fuselage/engine';
import { Effect, Layer, Schema, Stream } from 'effect';
import { committed, Port, respond_system_1 } from '@norbital-ai/fuselage-cli/test';
import { workspace, member } from './workspace.js';
import { personalAccount } from './personal-fixture.js';

it.live(
	'honors sys_integration.classifier modes, 30-message conversation window, and spawns a batched System Agent when needs_update fires',
	() =>
		Effect.gen(function* () {
			const seenDecisions: Parameters<Ai['Service']['ask']>[0][] = [];
			const seenAgentPrompts: string[] = [];
			const ports = Layer.succeed(Ai, {
				maxChoices: undefined,
				models: ['default'],
				catalog: Effect.succeed({ models: [{ id: 'default', label: 'Test' }], default: 'default' }),
				deciders: Effect.succeed({
					models: [{ id: 'default', label: 'Test' }],
					default: 'default'
				}),
				embed: () => Effect.die(new Error('unused')),
				ask: (request) =>
					Effect.gen(function* () {
						if ('company' in request.questions) seenDecisions.push(request);
						const companyIds = Object.keys(
							request.questions['company']?.type === 'choice'
								? request.questions['company'].criteria
								: {}
						).filter((id) => id !== 'none');
						const projectIds = Object.keys(
							request.questions['project']?.type === 'choice'
								? request.questions['project'].criteria
								: {}
						).filter((id) => id !== 'none' && id !== 'unclear');
						const msgText = JSON.stringify(request.state);
						const actionable = msgText.includes('update stage to qualified');
						return yield* Schema.decodeUnknownEffect(DecisionResult)({
							provider: 'test',
							cost_usd: 0,
							answers: Object.fromEntries(
								Object.entries(request.questions).map(([id, question]) => [
									id,
									question.type === 'score'
										? {
												type: 'score' as const,
												score: 0,
												level: 0,
												confidence: 0.95,
												probabilities: {},
												legend: {}
											}
										: question.type === 'noul'
											? {
													type: 'noul' as const,
													noul: actionable ? 0.9 : 0.1
												}
											: {
													type: 'choice' as const,
													choice:
														id === 'relevance'
															? 'useful'
															: id === 'company'
																? (companyIds[0] ?? 'none')
																: id === 'project'
																	? (projectIds[0] ?? 'none')
																	: id === 'text'
																		? 'complete'
																		: (Object.keys(question.criteria)[0] ?? ''),
													confidence: 0.95,
													probabilities: {}
												}
								])
							)
						}).pipe(Effect.orDie);
					}),
				infer: (req: AiRequest) =>
					Stream.succeed({
						_tag: 'Response' as const,
						response: (() => {
							seenAgentPrompts.push(JSON.stringify(req.messages));
							return {
								content: 'Reviewed client update.',
								tool_calls: [],
								finish: 'stop' as const,
								usage: { input: 10, output: 10 }
							};
						})()
					})
			});

			const t = yield* workspace({ ports });
			const admin = yield* t.as(t.admin);
			const alice = yield* member(t, ['sales', 'crm'], { email: 'alice@example.test' });
			const bob = yield* member(t, ['sales', 'crm'], { email: 'bob@example.test' });

			const companyRes = yield* admin.create.companies([{ name: 'Acme Corp' }]);
			const companyId = committed(companyRes).of('companies').id;
			const projectRes = yield* admin.create.projects([
				{ name: 'Acme Portal', company_id: companyId }
			]);
			if (projectRes.kind !== 'committed') throw new Error(JSON.stringify(projectRes));

			const aliceMail = yield* personalAccount(t, alice, 'personal_email');
			const bobMail = yield* personalAccount(t, bob, 'personal_email');

			// Configure Alice's mailbox with custom classifier guidance; turn Bob's mailbox auto-processing off
			const aliceConfigured = yield* (yield* t.as(alice)).update.sys_integration([
				{
					target: yield* t.target('sys_integration', aliceMail),
					set: {
						classifier: { enabled: true, guidance: 'Prioritize deployment questions.' }
					}
				}
			]);
			expect(aliceConfigured.kind).toBe('committed');
			const bobConfigured = yield* (yield* t.as(bob)).update.sys_integration([
				{
					target: yield* t.target('sys_integration', bobMail),
					set: { classifier: { enabled: false } }
				}
			]);
			expect(bobConfigured.kind).toBe('committed');

			// Two sequential emails in Alice's thread (reactive sys_message trigger -> sync_messages -> classify_messages)
			yield* t.receive(aliceMail, {
				id: '<alice-1@example.test>',
				thread: 'acme-thread-1',
				sent_at: '2026-10-01T02:00:00Z',
				from: { address: 'buyer@acme.test', name: 'Buyer' },
				to: [{ address: 'alice@example.test', name: null }],
				subject: 'Deployment kickoff',
				text: 'First note about Acme Portal deployment.',
				headers: {}
			});
			yield* t.receive(aliceMail, {
				id: '<alice-2@example.test>',
				thread: 'acme-thread-1',
				sent_at: '2026-10-01T02:05:00Z',
				from: { address: 'buyer@acme.test', name: 'Buyer' },
				to: [{ address: 'alice@example.test', name: null }],
				subject: 'Re: Deployment kickoff',
				text: 'Approved budget — please update stage to qualified and set a follow-up.',
				headers: {}
			});
			// Bob's mailbox has classifier.mode = 'off' -> reactive sync_messages is gated off
			yield* t.receive(bobMail, {
				id: '<bob-1@example.test>',
				sent_at: '2026-10-01T02:06:00Z',
				from: { address: 'someone@other.test', name: null },
				to: [{ address: 'bob@example.test', name: null }],
				subject: 'Ignored while off',
				text: 'Should not sync when classifier is off',
				headers: {}
			});

			// intake files each burst of captured messages once it settles (2 s)
			t.clock.advance('2s');
			yield* t.run_due();
			yield* t.settled();

			// Bob's off connection synced 0 activities
			const bobItems = yield* admin.query.activities({
				name: 'row',
				where: { source_user: { eq: bob.id } }
			});
			expect(bobItems.rows).toHaveLength(0);

			// Alice's second message received connection instructions AND earlier thread message as contextOnly
			expect(seenDecisions.length).toBeGreaterThanOrEqual(2);
			const secondDecision = seenDecisions.find((req) =>
				JSON.stringify(req.state).includes('update stage to qualified')
			);
			expect(secondDecision).toBeDefined();
			expect(secondDecision).toMatchObject({
				state: { channel_classifier: 'Prioritize deployment questions.' }
			});
			const parsedState = Schema.decodeUnknownSync(
				Schema.Struct({
					earlier: Schema.Array(Schema.Struct({ text: Schema.String, contextOnly: Schema.Boolean }))
				})
			)(secondDecision?.state);
			expect(
				parsedState.earlier.some(
					(e) => e.text.includes('First note about Acme Portal') && e.contextOnly
				)
			).toBe(true);

			// Actionable needs_update message spawned a batched System Agent task conversation
			const taskConvs = yield* t.db.rows(Schema.Struct({ id: Schema.String }), {
				text: "SELECT id FROM sys_conversation WHERE kind = 'task'",
				params: []
			});
			expect(taskConvs.length).toBeGreaterThanOrEqual(1);
			expect(seenAgentPrompts.length).toBeGreaterThanOrEqual(1);
		}).pipe(Effect.scoped)
);

it.live('older messages pass the words of their connection before System 1 is asked', () =>
	Effect.gen(function* () {
		const asked: string[] = [];
		const ports = Layer.succeed(Ai, {
			maxChoices: undefined,
			models: ['default'],
			catalog: Port.unavailable('ai.catalog'),
			deciders: Port.unavailable('ai.deciders'),
			embed: () => Port.unavailable('ai.embed'),
			infer: () => Stream.fromEffect(Port.unavailable('ai.infer')),
			ask: (request) => {
				if ('company' in request.questions) asked.push(JSON.stringify(request.state));
				return respond_system_1(request);
			}
		});
		const t = yield* workspace({ ports });
		const alice = yield* member(t, ['sales', 'crm'], { email: 'alice@example.test' });
		const line = yield* personalAccount(t, alice, 'personal_whatsapp');
		const set = Effect.fnUntraced(function* (classifier: {
			readonly enabled: boolean;
			readonly let_in?: string[];
			readonly keep_out?: string[];
		}) {
			const target = yield* t.target('sys_integration', line);
			committed(
				yield* (yield* t.as(alice)).update.sys_integration([{ target, set: { classifier } }])
			);
			t.clock.advance('2s');
			yield* t.run_due();
			yield* t.settled();
		});
		yield* set({ enabled: false });
		const said = [
			['02:00', 'Morning'],
			['02:05', 'Can you send a quote?'],
			['02:10', 'It is for forty chairs'],
			['02:12', 'Our newsletter has a quote of the day'],
			['02:38', 'By Friday'],
			['04:00', 'Lunch?']
		] as const;
		for (const [time, text] of said)
			yield* t.receive(line, {
				id: `older-${time}`,
				thread: '6590001234@s.whatsapp.net',
				sent_at: `2026-10-01T${time}:00Z`,
				from: { handle: '6590001234@s.whatsapp.net', name: 'Buyer' },
				text,
				attachments: []
			});
		yield* set({ enabled: true, let_in: ['quote'], keep_out: ['newsletter'] });
		const filed = yield* (yield* t.as(t.admin)).query.activities({
			name: 'row',
			where: { source_user: { eq: alice.id } },
			order_by: { occurred_at: 'asc' }
		});
		expect(
			filed.rows.map((row) => [row.detail, row.classification === 'ignored', row.classified_by])
		).toEqual([
			['Morning', true, 'hard_filter'],
			['Can you send a quote?', false, 'model'],
			['It is for forty chairs', false, 'model'],
			['Our newsletter has a quote of the day', true, 'hard_filter'],
			['By Friday', false, 'model'],
			['Lunch?', true, 'hard_filter']
		]);
		expect(asked).toHaveLength(3);
	}).pipe(Effect.scoped)
);
