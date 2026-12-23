import { expect, it } from '@effect/vitest';
import { Ai, DecisionResult } from '@norbital-ai/fuselage/engine';
import { Effect, Layer, Predicate, Schema, Stream } from 'effect';
import { wordsOf } from '../src/lib/conversations.js';
import { personalAccount } from './personal-fixture.js';
import { member, pageOf, recordOf, required, workspace } from './workspace.js';

it('a voice note’s placeholder is not something its sender said', () => {
	expect(wordsOf('[Audio]')).toBe('');
	expect(wordsOf('[Document: quote.pdf]')).toBe('');
	expect(wordsOf('[Audio] is broken on my phone')).toBe('[Audio] is broken on my phone');
	expect(wordsOf(null)).toBe('');
});

/** What System 1 says of each message, by its text: a verdict, and the job it names (or `none`, `unclear`). */
const SAID: {
	readonly [text: string]: readonly ['useful' | 'ignored', number, string, number];
} = {
	'The count screen must work offline.': ['useful', 0.97, 'Stock', 0.7],
	'Our accounts contact changes next month.': ['useful', 0.97, 'none', 0.7],
	'Please add export to Excel.': ['useful', 0.97, 'unclear', 0.8],
	'We also want a booking page.': ['useful', 0.97, 'Booking', 0.9],
	'Happy birthday!': ['ignored', 0.98, 'none', 0.9],
	'Noted on that.': ['ignored', 0.6, 'none', 0.9],
	'Do you build systems for bakeries?': ['useful', 0.97, 'none', 0.9],
	'Can your stock system help bakeries?': ['useful', 0.97, 'Stock', 0.9]
};

it.live(
	'files a likely job or its customer, ignores what is surely unrelated, and leaves the rest for review until a new job explains it',
	() =>
		Effect.gen(function* () {
			const conversations: unknown[] = [];
			const ports = Layer.succeed(Ai, {
				maxChoices: undefined,
				models: ['default'],
				catalog: Effect.succeed({ models: [{ id: 'default', label: 'Test' }], default: 'default' }),
				deciders: Effect.succeed({
					models: [{ id: 'default', label: 'Test' }],
					default: 'default'
				}),
				embed: () => Effect.die(new Error('unused')),
				infer: () => Stream.die(new Error('no message here changes a record')),
				ask: ({ questions, state }) =>
					Effect.gen(function* () {
						const project = questions['project'];
						const message = Predicate.isObject(state) ? String(state['message']) : '';
						const said = Object.entries(SAID).find(([text]) => message.includes(text))?.[1];
						const choice = (chosen: string, confidence: number) => ({
							type: 'choice',
							choice: chosen,
							confidence,
							probabilities: {}
						});
						if (project?.type !== 'choice' || said === undefined)
							// the platform's own triage keeps every message
							return {
								provider: 'test',
								cost_usd: 0,
								answers: Object.fromEntries(
									Object.entries(questions).map(([id, question]) => [
										id,
										question.type === 'choice'
											? choice(Object.keys(question.criteria)[0] ?? '', 0.95)
											: {
													type: 'score',
													score: 0,
													level: 0,
													confidence: 1,
													probabilities: {},
													legend: {}
												}
									])
								)
							};
						if (Predicate.isObject(state)) conversations.push(state['conversation']);
						const [relevance, sure, job, likely] = said;
						const named = Object.entries(project.criteria).find(([, label]) =>
							String(label).startsWith(`${job} (`)
						)?.[0];
						return {
							provider: 'test',
							cost_usd: 0,
							answers: {
								relevance: choice(relevance, sure),
								company: choice('none', 0.9),
								project: choice(named ?? (job === 'none' ? 'none' : 'unclear'), likely),
								needs_update: { type: 'noul', noul: 0.1 }
							}
						};
					}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(DecisionResult)), Effect.orDie)
			});
			const t = yield* workspace({ ports });
			const admin = yield* t.as(t.admin);
			const customer = yield* admin.act({ 'companies.create': [{ name: 'Acme' }] });
			if (customer.kind !== 'committed') throw new Error(JSON.stringify(customer));
			const company = recordOf(customer.records, 'companies', 0).id;
			const made = yield* admin.act({
				'contacts.create': [{ full_name: 'Ana', phone: '+65 8123 4500', company_id: company }],
				'projects.create': [
					{ name: 'Stock', company_id: company },
					{ name: 'Payroll', company_id: company }
				]
			});
			if (made.kind !== 'committed') throw new Error(JSON.stringify(made));
			const stock = recordOf(made.records, 'projects', 0).id;
			const phone = yield* personalAccount(
				t,
				yield* member(t, ['sales', 'crm']),
				'personal_whatsapp'
			);
			const say = (text: string, digits = '6581234500', thread = digits) =>
				t.receive(phone, {
					id: text,
					thread,
					...(thread === digits ? {} : { group: true, title: 'Acme x Us' }),
					sent_at: t.clock.now(),
					from: { handle: `${digits}@s.whatsapp.net`, name: 'Sender' },
					text,
					attachments: []
				});
			const settle = Effect.gen(function* () {
				t.clock.advance('2s');
				yield* t.run_due();
				yield* t.settled();
			});
			for (const text of Object.keys(SAID))
				yield* say(
					text,
					text.includes('bakeries') ? '6589999900' : undefined,
					text.includes('offline') ? 'group-1' : undefined
				);
			yield* settle;
			const filed = Effect.gen(function* () {
				const { rows } = pageOf(
					yield* admin.query({ activities: { where: { source_key: { eq: phone } } } }),
					'activities'
				);
				return (text: string) => required(rows.find((row) => row.detail === text));
			});
			const at = yield* filed;
			expect(at('The count screen must work offline.')).toMatchObject({
				classification: 'useful',
				company,
				project_id: stock
			});
			expect(conversations).toContain('Acme x Us');
			expect(at('Our accounts contact changes next month.')).toMatchObject({
				classification: 'useful',
				company,
				project_id: null
			});
			expect(at('Happy birthday!')).toMatchObject({ classification: 'ignored' });
			for (const text of [
				'Please add export to Excel.',
				'We also want a booking page.',
				'Noted on that.'
			])
				expect(at(text)).toMatchObject({ classification: 'review', company, project_id: null });
			for (const text of [
				'Do you build systems for bakeries?',
				'Can your stock system help bakeries?'
			])
				expect(at(text)).toMatchObject({
					classification: 'review',
					company: null,
					project_id: null,
					reason: 'The sender is not one of your contacts.'
				});

			// the job the message was about is opened: it files itself, and what is still unclear keeps waiting
			const opened = yield* admin.act({
				'projects.create': [{ name: 'Booking', company_id: company }]
			});
			if (opened.kind !== 'committed') throw new Error(JSON.stringify(opened));
			yield* settle;
			const after = yield* filed;
			expect(after('We also want a booking page.')).toMatchObject({
				classification: 'useful',
				project_id: recordOf(opened.records, 'projects', 0).id
			});
			expect(after('Please add export to Excel.')).toMatchObject({ classification: 'review' });
		}).pipe(Effect.scoped)
);
