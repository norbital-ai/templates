import { Effect, Schema } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { apolloAccount, ApolloMessages } from '../service/outreach/io.js';
import { COHORT_MEMBERS, progress, type ApolloMessage } from '../service/outreach/+service.js';

const PER_PAGE = 100;
const WINDOW_PAGES = 10;
const MAX_WINDOWS = 50;

export default automation({
	description: 'automations.sync_cohort.description',
	input: { cohort: { kind: 'ref', to: 'cohorts' } },
	policies: ['hq_automation'],
	starters: ['sales'],
	concurrency: { max: 1 },
	agent: 'confirm',
	run: function* (input, ctx) {
		const apollo = yield* apolloAccount(ctx);
		if (apollo === null) return yield* ctx.refuse('errors.apollo_account');
		const read = yield* Effect.all(
			{
				cohorts: ctx.query.cohorts({
					name: 'row',
					where: { id: { eq: input.cohort } },
					limit: 1
				}),
				cohort_members: ctx.query.cohort_members({
					name: 'row',
					where: { cohort: { eq: input.cohort } },
					limit: COHORT_MEMBERS,
					omit: ['projects_sent']
				})
			},
			{ concurrency: 'unbounded' }
		);
		const cohort = read.cohorts.rows[0];
		if (cohort === undefined) return yield* ctx.refuse('errors.record_unavailable');
		if (read.cohort_members.next !== null)
			return yield* ctx.refuse('errors.cohort_too_large', { values: { max: COHORT_MEMBERS } });
		const sequence = cohort.apollo_sequence_id ?? null;
		if (sequence === null) return yield* ctx.refuse('errors.cohort_not_launched');

		const search = Effect.fnUntraced(function* (filter: Readonly<Record<string, string>>) {
			const messages: ApolloMessage[] = [];
			const seenIds = new Set<string>();
			let cursor: string | null = null;

			for (let window = 0; window < MAX_WINDOWS; window++) {
				let newestInWindow: string | null = null;
				let reachedEnd = false;
				let addedInWindow = 0;

				for (let page = 1; page <= WINDOW_PAGES; page++) {
					const answer: typeof ApolloMessages.Type = yield* ctx
						.request(apollo.instance, {
							method: 'GET',
							path: '/api/v1/emailer_messages/search',
							query: {
								'emailer_campaign_ids[]': sequence,
								...filter,
								...(cursor === null ? {} : { 'completed_at[gte]': cursor }),
								sort_by_field: 'completed_at',
								sort_ascending: true,
								page,
								per_page: PER_PAGE
							},
							output: { kind: 'json' }
						})
						.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloMessages)));

					for (const message of answer.emailer_messages) {
						if (message.id !== undefined) {
							if (seenIds.has(message.id)) continue;
							seenIds.add(message.id);
						}
						messages.push(message);
						addedInWindow += 1;
						if (
							message.completed_at != null &&
							(newestInWindow === null || message.completed_at > newestInWindow)
						) {
							newestInWindow = message.completed_at;
						}
					}
					if (page >= (answer.pagination?.total_pages ?? 1)) {
						reachedEnd = true;
						break;
					}
				}
				if (
					reachedEnd ||
					newestInWindow === null ||
					newestInWindow === cursor ||
					addedInWindow === 0
				)
					break;
				cursor = newestInWindow;
			}
			return messages;
		});

		const [messages, unsubscribed] = yield* Effect.all([
			search({}),
			search({ 'emailer_message_stats[]': 'unsubscribed' })
		]);
		const by = progress(
			messages,
			new Set(unsubscribed.flatMap((message) => message.contact_id ?? []))
		);
		const updates = read.cohort_members.rows.flatMap((member) => {
			const seen = member.apollo_contact_id == null ? undefined : by.get(member.apollo_contact_id);
			if (seen === undefined) return [];
			const step = Math.max(member.step ?? 0, seen.step);
			const replied = member.replied || seen.replied;
			const stopped = member.stopped ?? seen.stopped;
			return step === (member.step ?? 0) && replied === member.replied && stopped === member.stopped
				? []
				: [
						{
							target: { id: member.id, revision: member.revision },
							set: { step, replied, stopped }
						}
					];
		});
		yield* ctx.transaction([
			...(updates.length > 0 ? [ctx.update.cohort_members(updates)] : []),
			ctx.update.cohorts([
				{ target: { id: cohort.id, revision: cohort.revision }, set: { synced_at: ctx.now } }
			])
		]);
		yield* ctx.progress({ text: `${updates.length} leads updated` });
	}
});
