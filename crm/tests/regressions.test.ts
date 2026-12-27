import { expect, layer } from '@effect/vitest';
import { Effect, Layer, Schema, Stream } from 'effect';
import { Ai, Convert, DecisionResult, Port, type Json } from '@norbital-ai/fuselage/engine';
import { committed, JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Instant, type Id } from '@norbital-ai/fuselage';
import { personalAccount } from './personal-fixture.js';
import { connectedAccount, member, nativeId, runRows, sharedWorkspace } from './workspace.js';

let nextDecision: Readonly<Record<string, Json>> | null = null;
let ingestSucceeds = false;

const choice = (chosen: string, confidence: number) => ({
	type: 'choice' as const,
	choice: chosen,
	confidence,
	probabilities: {}
});

const aiPorts = Layer.succeed(Ai, {
	maxChoices: undefined,
	models: ['default'],
	catalog: Effect.succeed({ models: [{ id: 'default', label: 'Test' }], default: 'default' }),
	deciders: Effect.succeed({ models: [{ id: 'default', label: 'Test' }], default: 'default' }),
	ask: () =>
		Effect.gen(function* () {
			if (nextDecision === null)
				return yield* Port.unavailable('ai.sys_1', 'No scripted decision configured.');
			return yield* Schema.decodeUnknownEffect(DecisionResult)({
				provider: 'test',
				cost_usd: 0,
				...nextDecision
			}).pipe(Effect.mapError(Port.failure('regressionsDecision')));
		}),
	infer: () => Stream.fromEffect(Port.unavailable('ai', 'unused')),
	embed: () => Port.unavailable('ai.embed')
});

const convertPorts = Layer.succeed(Convert, {
	targets: [],
	convert: () => Port.unavailable('convert'),
	ingest: () =>
		ingestSucceeds
			? Effect.succeed({
					kind: 'document' as const,
					html: '<section data-speaker="S1" data-start="0" data-end="3"><time>00:00:00</time> Please send the signed SOW tomorrow.</section>',
					images: [],
					meta: { stats: { pages: null, bytes: 3, cpuMs: 0, wallMs: 0 } }
				})
			: Effect.fail(Port.failure('convert.ingest')(new Error('transient whisper outage')))
});

layer(
	sharedWorkspace({
		now: '2026-10-01T02:00:00Z',
		ports: Layer.merge(aiPorts, convertPorts)
	}),
	{ excludeTestServices: true }
)('p0/p1 regressions', (it) => {
	it.effect(
		'classify_messages keeps useful messages filed and schedules zero retries when system agents are disabled',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* t.db.write({
					text: `INSERT INTO sys_config (key, value) VALUES ('agent', $1)
						ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
					params: [
						JSON.stringify({
							monthly: null,
							member: null,
							translation: null,
							policies: {},
							models: [],
							system1: null,
							system2: null,
							system: { automations: false, monthly: 10, task: 1 }
						})
					]
				});

				const company = committed(
					yield* admin.create.companies([{ name: 'Disabled Agent Co' }])
				).of('companies').id;
				const contact = committed(
					yield* admin.create.contacts([
						{
							full_name: 'Nadia Lim',
							phone: '+65 8123 9901',
							company_id: company
						}
					])
				).of('contacts').id;

				const sales = yield* member(t, ['sales', 'crm']);
				const phone = yield* personalAccount(t, sales, 'personal_whatsapp');

				nextDecision = {
					answers: {
						relevance: choice('useful', 0.96),
						company: choice(company, 0.96),
						project: choice('none', 0.9),
						needs_update: { type: 'noul', noul: 0.95 }
					}
				};

				yield* t.receive(phone, {
					id: 'wa-disabled-agent',
					thread: '6581239901@s.whatsapp.net',
					sent_at: t.clock.now(),
					from: { handle: '6581239901@s.whatsapp.net', name: 'Nadia' },
					text: 'Please create a follow-up to send our revised quote.',
					attachments: []
				});
				t.clock.advance('2s');
				yield* t.run_due();

				const filed = (yield* admin.query.activities({
					name: 'row',
					where: { source_key: { eq: phone } }
				})).rows;
				expect(filed).toHaveLength(1);
				expect(filed[0]).toMatchObject({
					classification: 'useful',
					company,
					contact_id: contact
				});
				expect(yield* t.quiet('classify_messages')).toBe(true);
				expect((yield* runRows(t, 'classify_messages')).every((r) => r.state === 'succeeded')).toBe(
					true
				);
			})
	);

	it.effect(
		'sync_messages attaches voice notes to meeting_recordings atomically so failed transcription retries without losing the message',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				nextDecision = null;
				ingestSucceeds = false;

				const company = committed(yield* admin.create.companies([{ name: 'Voice Note Co' }])).of(
					'companies'
				).id;
				yield* admin.create.contacts([
					{ full_name: 'Owen Tan', phone: '+65 8123 9902', company_id: company }
				]);
				const sales = yield* member(t, ['sales', 'crm']);
				const phone = yield* personalAccount(t, sales, 'personal_whatsapp');

				const uploaded = yield* admin.upload('meeting_recordings.audio', {
					name: 'voice-note.ogg',
					mime: 'audio/ogg',
					bytes: new Uint8Array([79, 103, 103, 83])
				});
				if (uploaded.kind !== 'committed') throw new Error('upload failed');

				yield* t.receive(phone, {
					id: 'wa-voice-note',
					thread: '6581239902@s.whatsapp.net',
					sent_at: t.clock.now(),
					from: { handle: '6581239902@s.whatsapp.net', name: 'Owen' },
					text: '',
					attachments: []
				});
				const msg = (yield* admin.query.sys_message({
					name: 'default',
					where: { integration: { eq: phone } }
				})).rows[0];
				if (msg === undefined || msg.conversation === null)
					throw new Error('Missing received voice message');
				yield* t.db.write({
					text: 'UPDATE sys_conversation SET inputs = $2::jsonb WHERE id = $1',
					params: [msg.conversation, JSON.stringify([{ ...uploaded.output, message: msg.id }])]
				});

				t.clock.advance('2s');
				yield* t.run_due();

				const [activity] = (yield* admin.query.activities({
					name: 'row',
					where: { source_key: { eq: phone } }
				})).rows;
				expect(activity).toMatchObject({
					detail: '[voice note — transcription failed]'
				});
				if (activity === undefined) throw new Error('Expected activity');
				const activityId = nativeId('activities', activity.id);

				const [recording] = (yield* admin.query.meeting_recordings({
					name: 'row',
					where: { meeting: { eq: activityId } }
				})).rows;
				expect(recording).toMatchObject({ transcription: 'failed' });
				if (recording === undefined) throw new Error('Expected recording');

				ingestSucceeds = true;
				nextDecision = {
					answers: {
						relevance: choice('useful', 0.95),
						company: choice(company, 0.95),
						project: choice('none', 0.9),
						needs_update: { type: 'noul', noul: 0.1 }
					}
				};
				yield* admin.update.meeting_recordings([
					{
						target: yield* t.target(
							'meeting_recordings',
							nativeId('meeting_recordings', recording.id)
						),
						set: { transcription: 'pending' }
					}
				]);
				yield* t.run_due();

				const [after] = (yield* admin.query.activities({
					name: 'row',
					where: { id: { eq: activityId } }
				})).rows;
				expect(after).toMatchObject({
					classification: 'useful',
					company,
					detail: 'Please send the signed SOW tomorrow.'
				});
			})
	);

	it.effect(
		'refresh_job_capture_rules re-queues >400 messages in batches without hitting a depth-8 cutoff',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				nextDecision = null;

				const company = committed(yield* admin.create.companies([{ name: 'Bulk Replay Co' }])).of(
					'companies'
				).id;
				const project = committed(
					yield* admin.create.projects([{ name: 'Bulk Replay Job', company_id: company }])
				).of('projects').id;

				const sales = yield* member(t, ['sales', 'crm']);
				const phone = yield* personalAccount(t, sales, 'personal_whatsapp');

				const total = 420;
				yield* t.receive(
					phone,
					Array.from({ length: total }, (_, i) => ({
						id: `bulk-msg-${i + 1}`,
						thread: '6581239903@s.whatsapp.net',
						sent_at: t.clock.now(),
						from: { handle: '6581239903@s.whatsapp.net', name: 'Bulk Sender' },
						text: `Bulk update ${i + 1}`,
						attachments: []
					}))
				);
				const rawMsgs = (yield* admin.query.sys_message({
					name: 'default',
					where: { integration: { eq: phone } },
					order_by: { seq: 'asc' },
					limit: 500
				})).rows;
				expect(rawMsgs).toHaveLength(total);

				const chunkSize = 100;
				for (let offset = 0; offset < rawMsgs.length; offset += chunkSize) {
					const slice = rawMsgs.slice(offset, offset + chunkSize);
					yield* admin.create.activities(
						slice.map((msg, idx) => ({
							kind: 'message' as const,
							subject: `Bulk msg ${offset + idx}`,
							company,
							project_id: project,
							source_key: phone,
							source_message: nativeId('sys_message', msg.id),
							source_seq: msg.seq,
							classification: 'ignored' as const,
							classified_by: 'model' as const,
							occurred_at: Instant.make('2026-10-01T01:00:00Z')
						}))
					);
				}

				yield* admin.update.projects([
					{
						target: yield* t.target('projects', project),
						set: { capture_rules: 'Capture all shipping milestones.' }
					}
				]);
				yield* t.run_due();

				const runs = yield* runRows(t, 'refresh_job_capture_rules');
				expect(runs.length).toBeGreaterThanOrEqual(1);
				expect(runs.every((r) => r.state === 'succeeded')).toBe(true);

				const stillIgnored = (yield* admin.query.activities({
					name: 'row',
					where: { company: { eq: company }, classification: { eq: 'ignored' } },
					limit: 500
				})).rows;
				expect(stillIgnored).toHaveLength(0);
			})
	);

	it.effect(
		'send_message replies cleanly on shared workspace telegram, slack, and discord threads',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);

				const channels: readonly {
					readonly kind: 'telegram' | 'slack' | 'discord';
					readonly name: string;
					readonly payload: Json;
				}[] = [
					{
						kind: 'telegram',
						name: 'Workspace Telegram',
						payload: {
							id: 'tg-1',
							thread: 'tg-chat-1',
							sent_at: t.clock.now(),
							from: { handle: 'alice_tg', name: 'Alice' },
							text: 'Telegram ping',
							attachments: []
						}
					},
					{
						kind: 'slack',
						name: 'Workspace Slack',
						payload: {
							id: 'sl-1',
							thread: 'C01234',
							sent_at: t.clock.now(),
							from: { handle: 'U01234', name: 'Alice' },
							text: 'Slack ping',
							attachments: []
						}
					},
					{
						kind: 'discord',
						name: 'Workspace Discord',
						payload: {
							id: 'dc-1',
							thread: '99887766',
							sent_at: t.clock.now(),
							from: { handle: '11223344', name: 'Alice' },
							text: 'Discord ping',
							attachments: []
						}
					}
				];

				for (const channel of channels) {
					const instance: Id<'sys_integration'> = yield* connectedAccount(
						t,
						channel.kind,
						channel.name
					);
					yield* t.receive(instance, channel.payload);
					t.clock.advance('2s');
					yield* t.run_due();

					const msg = (yield* admin.query.sys_message({
						name: 'default',
						where: { integration: { eq: instance } }
					})).rows[0];
					if (msg === undefined) throw new Error(`Missing message for ${channel.kind}`);

					const existing = (yield* admin.query.activities({
						name: 'row',
						where: { source_message: { eq: nativeId('sys_message', msg.id) } },
						limit: 1
					})).rows[0];
					const activityId =
						existing !== undefined
							? nativeId('activities', existing.id)
							: committed(
									yield* admin.create.activities([
										{
											kind: 'message',
											subject: `${channel.kind} thread`,
											source_message: nativeId('sys_message', msg.id)
										}
									])
								).of('activities').id;

					const replyText = `Reply via ${channel.kind}`;
					yield* admin.run('send_message', { activity: activityId, text: replyText }, JobResult);
					yield* t.run_due();

					expect(t.fakes.links.sent.at(-1)).toMatchObject({
						instance,
						message: { text: replyText }
					});
				}
			})
	);
});
