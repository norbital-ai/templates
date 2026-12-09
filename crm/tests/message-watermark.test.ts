import { expect, layer } from '@effect/vitest';
import { TestWorkspace, JobResult, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { scriptedDecision } from './model.js';
import { personalAccount } from './personal-fixture.js';
import { idOf, member, sharedWorkspace, required, targetOf } from './workspace.js';

const NOW = '2026-10-21T02:00:00Z';
const chat = (id: string, sentAt: string) => ({
	id,
	thread: '6580000000@s.whatsapp.net',
	sent_at: sentAt,
	source_at: sentAt,
	from: { handle: '6580000000@s.whatsapp.net', name: 'Customer' },
	text: id,
	attachments: []
});
const Watermark = Schema.Struct({ id: idOf('message_filing'), filed_through: Schema.Int });
/** The stored watermark: every message up to it is filed. */
const watermark = (t: Kit) =>
	t.db
		.rows(Watermark, { text: 'SELECT id, filed_through FROM message_filing', params: [] })
		.pipe(Effect.map((rows) => required(rows[0])));

const model = scriptedDecision([]);
layer(sharedWorkspace({ now: NOW, ports: model.ports }), { excludeTestServices: true })(
	'message watermark',
	(it) => {
		it.effect(
			'keeps how far history is filed, and starts over when a connection changes what it admits',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const phone = yield* personalAccount(
						t,
						yield* member(t, ['sales', 'crm']),
						'personal_whatsapp'
					);
					yield* t.receive(phone, chat('first', '2026-10-21T01:00:00Z'));
					yield* t.receive(phone, chat('second', '2026-10-21T01:30:00Z'));
					// intake files each burst of captured messages once it settles (2 s)
					t.clock.advance('2s');
					yield* t.run_due();
					yield* admin.run('sync_messages', {}, JobResult);
					yield* t.run_due();
					const last = required(
						(yield* t.db.rows(Schema.Struct({ seq: Schema.Int }), {
							text: 'SELECT max(seq)::int AS seq FROM sys_message WHERE integration = $1',
							params: [phone]
						}))[0]
					).seq;
					const filed = yield* watermark(t);
					expect(filed.filed_through).toBe(last);

					// a changed import start may admit messages below the watermark, so the backlog is read from the start again
					yield* admin.act({
						'message_filing.update': [
							{
								target: yield* targetOf(t, 'message_filing', filed.id),
								set: { filed_through: last + 1000 }
							}
						]
					});
					expect((yield* watermark(t)).filed_through).toBe(last + 1000);
					yield* admin.act({
						'sys_integration.update': [
							{
								target: yield* targetOf(t, 'sys_integration', phone),
								set: {
									import_start: {
										kind: 'since',
										at: '2026-10-21T00:30:00Z',
										zone: 'Asia/Singapore',
										origin: 'date'
									}
								}
							}
						]
					});
					t.clock.advance('2s');
					yield* t.run_due();
					expect((yield* watermark(t)).filed_through).toBe(last);
				})
		);
	}
);
