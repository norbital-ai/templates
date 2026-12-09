import { expect, layer } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';
import { Effect, Schema } from 'effect';
import { skipRacedWrite } from '../src/lib/message-import.js';
import { member, nativeId, recordOf, required, targetOf, pageOf } from './workspace.js';

// `seed/test`: one customer with a closed and an open job and its PIC Casey; one with two jobs and its PIC Dana
const single = nativeId('companies', '019b76da-afd0-7000-8a8f-a44b6ff1a5be');
const double = nativeId('companies', '019b76da-b3b8-7000-8a30-fd701b156c56');
const portal = nativeId('projects', '019b76da-dac8-7000-a069-14bd3781606e');
const website = nativeId('projects', '019b76da-deb0-7000-957d-55caa529eb0b');
const payroll = nativeId('projects', '019b76da-e298-7000-91ed-70348734466f');
const casey = nativeId('contacts', '019b76da-bb88-7000-bffe-168f4372e68e');

layer(TestWorkspace.layer({ root: `${process.cwd()}/` }), { excludeTestServices: true })(
	'message filing',
	(it) => {
		it.effect(
			'files messages on capture, retries at the oldest deadline, and preserves manual filing',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const sales = yield* member(t, ['sales', 'crm']);
					const drainClassification = t.run_due().pipe(
						Effect.map(({ failed }) => {
							expect(
								failed.filter(
									({ automation }) =>
										automation === 'classify_messages' ||
										automation.startsWith('activities.effect.')
								)
							).toEqual([]);
						})
					);
					const message = (seq: number, subject: string, handle: string, detail: string) => ({
						kind: 'message' as const,
						classification: 'pending' as const,
						subject,
						handle,
						detail,
						source_seq: seq
					});
					const created = yield* admin.act({
						'activities.create': [
							message(1, 'Casey', '6591000001@s.whatsapp.net', 'Can we talk tomorrow?'),
							message(2, 'Re: website rebuild timeline', 'Dana <dana@two.test>', 'Dates attached.'),
							message(3, 'Quick question', 'dana@two.test', 'Are you free?'),
							message(4, 'Another question', 'dana@two.test', 'Still free?')
						]
					});
					if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
					const [only, named, unclear, filed] = [0, 1, 2, 3].map(
						(index) => recordOf(created.records, 'activities', index).id
					);
					expect(
						(yield* (yield* t.as(sales)).act({
							'activities.update': [
								{
									target: yield* targetOf(t, 'activities', required(filed)),
									set: { project_id: payroll }
								}
							]
						})).kind
					).toBe('committed');
					const firstAttempt = t.clock.now();
					yield* drainClassification;
					const row = (id: typeof only) =>
						admin
							.query({ activities: { where: { id: { eq: required(id) } }, limit: 1 } })
							.pipe(Effect.map((answer) => pageOf(answer, 'activities').rows[0] ?? null));
					expect(yield* row(only)).toMatchObject({
						classification: 'useful',
						company: single,
						contact_id: casey,
						project_id: portal
					});
					expect(yield* row(named)).toMatchObject({
						classification: 'useful',
						company: double,
						project_id: website
					});
					expect(yield* row(unclear)).toMatchObject({
						classification: 'pending',
						classified_at: firstAttempt,
						company: double,
						project_id: null
					});
					expect(yield* row(filed)).toMatchObject({
						classification: 'useful',
						classified_by: 'manual',
						company: double,
						project_id: payroll
					});

					t.clock.advance('1min');
					const laterAttempt = t.clock.now();
					const later = yield* admin.act({
						'activities.create': [message(5, 'Unclear request', 'dana@two.test', 'Can you help?')]
					});
					if (later.kind !== 'committed') throw new Error(JSON.stringify(later));
					const laterId = recordOf(later.records, 'activities').id;
					yield* drainClassification;
					expect(yield* row(laterId)).toMatchObject({ classified_at: laterAttempt });

					t.clock.advance('239s');
					yield* drainClassification;
					expect(yield* row(unclear)).toMatchObject({ classified_at: firstAttempt });

					t.clock.advance('1s');
					yield* drainClassification;
					expect(yield* row(unclear)).toMatchObject({ classified_at: t.clock.now() });
					expect(yield* row(laterId)).toMatchObject({ classified_at: laterAttempt });
				})
		);

		it.effect(
			'files unfiled review messages directly via activities_file and enforces sales & customer integrity',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const sales = yield* t.as(yield* member(t, ['sales', 'crm']));
					const outsider = yield* t.as(yield* member(t, ['crm']));
					const created = yield* admin.act({
						'activities.create': [
							{
								kind: 'message',
								classification: 'review',
								subject: 'Ambiguous WhatsApp note',
								handle: '6599990001@s.whatsapp.net',
								detail: 'Which project should this invoice go under?',
								reason: 'No matching PIC on file.',
								source_seq: 901
							},
							{
								kind: 'message',
								classification: 'review',
								subject: 'Second unfiled WhatsApp note',
								handle: '6599990001@s.whatsapp.net',
								detail: 'Following up on the earlier message.',
								reason: 'No matching PIC on file.',
								source_seq: 902
							}
						]
					});
					if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
					const first = recordOf(created.records, 'activities', 0).id;
					const second = recordOf(created.records, 'activities', 1).id;

					// non-sales member cannot run activities_file
					expect(
						yield* Effect.flip(
							outsider.run(
								'activities_file',
								{ activities: [first], company: single, project: portal },
								Schema.Unknown
							)
						)
					).toMatchObject({ _tag: 'ActRefused' });

					// a job of another customer is refused
					expect(
						yield* Effect.flip(
							sales.run(
								'activities_file',
								{ activities: [first], company: single, project: website },
								Schema.Unknown
							)
						)
					).toMatchObject({ _tag: 'ActRefused', key: 'errors.project_not_customer' });

					// sales files both under their customer, job and PIC
					yield* sales.run(
						'activities_file',
						{ activities: [first, second], company: single, project: portal, contact: casey },
						Schema.Unknown
					);
					const filedRows = pageOf(
						yield* sales.query({
							activities: {
								where: { id: { in: [first, second] } },
								fields: ['classification', 'classified_by', 'company', 'project_id', 'contact_id']
							}
						}),
						'activities'
					).rows;
					expect(filedRows).toHaveLength(2);
					for (const row of filedRows) {
						expect(row).toMatchObject({
							classification: 'useful',
							classified_by: 'manual',
							company: single,
							project_id: portal,
							contact_id: casey
						});
					}
				})
		);

		it.effect('skips only a raced per-message write', () =>
			Effect.gen(function* () {
				expect(yield* skipRacedWrite(Effect.succeed('committed'))).toBe('committed');
				expect(yield* skipRacedWrite(Effect.fail(new ActConflict({ records: [] })))).toBeNull();
				expect(
					yield* skipRacedWrite(
						Effect.fail(
							new ActRefused({
								code: 'refused',
								message: 'Outside selection.',
								field: 'source_message'
							})
						)
					)
				).toBeNull();
				expect(
					yield* Effect.flip(
						skipRacedWrite(
							Effect.fail(
								new ActRefused({ code: 'refused', message: 'Set a due date.', field: 'due_on' })
							)
						)
					)
				).toMatchObject({ _tag: 'ActRefused', field: 'due_on' });
			})
		);
	}
);
