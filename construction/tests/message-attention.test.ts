import { Effect, Layer } from 'effect';
import { fileURLToPath } from 'node:url';
import type { Where } from '@norbital-ai/fuselage';
import { Convert, Port } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { committed, expect, it, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { needsAttention, refile } from '../src/data/model/project_messages/attention.js';
import { recordOf } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

let reachable = false;
const ConvertLayer = Layer.succeed(Convert, {
	targets: [],
	convert: () => Port.unavailable('convert'),
	ingest: () =>
		reachable
			? Effect.succeed({
					kind: 'document' as const,
					html: '<section data-speaker="S1" data-start="0" data-end="2"><time>00:00:00</time> SVN-02 slab poured.</section>',
					images: [],
					meta: { stats: { pages: null, bytes: 3, cpuMs: 0, wallMs: 0 } }
				})
			: Effect.fail(new FacilityFailure({ kind: 'upstream', message: 'No answer.' }))
});

it.layer(
	TestWorkspace.layer({
		root,
		now: '2026-06-15T06:00:00.000Z',
		ports: ConvertLayer
	})
)('message attention', (it) => {
	it.effect('a voice note heard on a retry is routed and extracted for its project', () =>
		Effect.gen(function* () {
			reachable = false;
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const recording = yield* admin.upload('project_messages.recording', {
				name: 'note.m4a',
				mime: 'audio/mp4',
				bytes: new Uint8Array([1, 2, 3])
			});
			if (recording.kind !== 'committed') throw new Error('Recording upload failed');
			const setup = yield* admin.transaction([
				admin.create.projects([
					{ project_name: 'Synthetic Annex', project_number: 'SVN-01' },
					{ project_name: 'Synthetic Block', project_number: 'SVN-02' }
				]),
				admin.create.project_messages([
					{ subject: 'Voice note', recording: recording.output, transcription: 'pending' }
				])
			]);
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			const block = recordOf(setup.records, 'projects', 1).id;
			const message = committed(setup).of('project_messages').id;
			const read = (where: Where<'project_messages'>) =>
				admin.query
					.project_messages({ name: 'row', where, limit: 1 })
					.pipe(Effect.map((project_messages) => project_messages.rows[0]));
			const waiting = read({ and: [needsAttention, { id: { eq: message } }] });

			yield* t.run_due();
			const unheard = yield* waiting;
			if (unheard === undefined) throw new Error('The unheard voice note is not waiting');
			expect(unheard).toMatchObject({
				id: message,
				transcription: 'failed',
				transcription_error: 'No answer.',
				classification: 'review',
				project_id: null
			});

			reachable = true;
			const again = refile(unheard);
			if (again === null) throw new Error('The unheard voice note cannot be retried');
			yield* admin.update.project_messages([{ target: unheard, set: again }]);
			yield* t.run_due();
			expect(yield* waiting).toBeUndefined();
			const heard = yield* read({ id: { eq: message } });
			if (heard === undefined) throw new Error('The voice note is gone');
			expect(heard).toMatchObject({
				detail: 'SVN-02 slab poured.',
				transcription: 'done',
				transcription_error: null,
				classification: 'useful',
				project_id: block,
				extraction_status: 'pending'
			});

			t.clock.advance('59min');
			yield* t.run_due();
			expect(yield* waiting).toBeUndefined();
			t.clock.advance('2min');
			yield* t.run_due();
			const failed = yield* waiting;
			if (failed === undefined) throw new Error('The stopped extraction is not waiting');
			expect(failed).toMatchObject({ id: message, extraction_status: 'failed' });
			expect(refile(failed)).toEqual({ classification: 'useful', extraction_status: 'pending' });
			yield* admin.update.project_messages([
				{ target: failed, set: { classification: 'ignored' } }
			]);
			expect(yield* waiting).toBeUndefined();
		})
	);

	it.effect(
		'a message a person ignored stays ignored when a classifier or the directory changes',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const account = yield* admin.create.sys_integration([
					{ integration: 'whatsapp', name: 'Site line', owner: null }
				]);
				const line = committed(account).of('sys_integration');
				const setup = yield* admin.transaction([
					admin.create.projects([{ project_name: 'Synthetic Wing', project_number: 'SVN-03' }]),
					admin.create.project_messages([
						{
							subject: 'SVN-03 lunch order',
							handle: '6590001111@s.whatsapp.net',
							source_key: line.id,
							classification: 'review',
							classified_by: 'model',
							extraction_status: 'none'
						}
					])
				]);
				if (setup.kind !== 'committed') throw new Error('Setup failed');
				const msgRef = committed(setup).of('project_messages');
				yield* admin.update.project_messages([
					{ target: msgRef, set: { classification: 'ignored' } }
				]);
				const classification = admin.query
					.project_messages({ name: 'row', where: { id: { eq: msgRef.id } }, limit: 1 })
					.pipe(Effect.map((project_messages) => project_messages.rows[0]?.classification));
				expect(yield* classification).toBe('ignored');

				yield* admin.update.sys_integration([
					{
						target: line,
						set: { classifier: { enabled: true, guidance: 'Keep every site message.' } }
					}
				]);
				yield* t.run_due();
				expect(yield* classification).toBe('ignored');

				yield* admin.create.contacts([{ full_name: 'Synthetic Foreman', phone: '+65 9000 1111' }]);
				yield* t.run_due();
				expect(yield* classification).toBe('ignored');
			})
	);

	it.effect('older messages pass the words of their connection before anything routes them', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const setup = yield* admin.transaction([
				admin.create.projects([{ project_name: 'Synthetic Pier', project_number: 'SVN-04' }]),
				admin.create.sys_integration([
					{
						integration: 'whatsapp',
						name: 'Pier line',
						owner: null,
						classifier: { enabled: false }
					}
				])
			]);
			const line = committed(setup).of('sys_integration');
			for (const [time, text] of [
				['01:00', 'SVN-04 good morning'],
				['01:05', 'SVN-04 concrete is late'],
				['01:10', 'SVN-04 by two hours'],
				['01:12', 'SVN-04 raffle, concrete prizes'],
				['03:00', 'SVN-04 lunch?']
			])
				yield* t.receive(line.id, {
					id: `older-${time}`,
					thread: 'pier@g.us',
					sent_at: `2026-06-15T${time}:00.000Z`,
					from: { handle: '6590002222@s.whatsapp.net', name: 'Foreman' },
					text: text ?? '',
					attachments: []
				});
			yield* admin.update.sys_integration([
				{
					target: line,
					set: { classifier: { enabled: true, let_in: ['concrete'], keep_out: ['raffle'] } }
				}
			]);
			t.clock.advance('2s');
			yield* t.run_due();
			const filed = yield* admin.query.project_messages({
				name: 'row',
				where: { source_key: { eq: line.id } },
				order_by: { occurred_at: 'asc' }
			});
			expect(filed.rows.map((row) => [row.detail, row.classification])).toEqual([
				['SVN-04 good morning', 'ignored'],
				['SVN-04 concrete is late', 'useful'],
				['SVN-04 by two hours', 'useful'],
				['SVN-04 raffle, concrete prizes', 'ignored'],
				['SVN-04 lunch?', 'ignored']
			]);
		})
	);
});
