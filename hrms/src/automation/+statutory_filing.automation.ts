import { automation, new_id, PlainDate, type WriteInput } from '@norbital-ai/fuselage';
import { Effect, Hash, Schema } from 'effect';
import { lawRead, lawsOf, standing } from '../data/model/jurisdiction/service/law.js';
import { queryRows } from '../service/reads/io.js';
import { Refusal, stableJson } from '../service/foundation/+service.js';
import {
	FAMILIES,
	planChanges,
	referenceSources,
	sortFindings,
	text
} from '../data/model/statutory_finding/service/research.js';

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));
/** What a research agent answers, as `statutory_research` hands it on. */
const Answer = Schema.Struct({
	findings: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				memo: Text,
				instrument: Schema.String,
				title: Schema.String,
				fit: Schema.Literals(['VALUE', 'ROW', 'STRUCTURAL']),
				families: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
				summary: Text,
				announced_on: Text,
				source_urls: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
				source_quote: Text,
				notes: Text
			})
		)
	),
	new_sources: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				url: Schema.String,
				title: Schema.String,
				family: Text,
				replaces_url: Text
			})
		)
	),
	changes: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				row_code: Text,
				field_path: Schema.String,
				new_value: Schema.optionalKey(Schema.NullOr(Schema.Json)),
				effective_from: Text,
				notes: Text
			})
		)
	),
	/** What a drafting agent found not published yet: a date of effect, a value. */
	missing: Text,
	/** A drafting agent's word on why the instrument changes nothing of its family. */
	notes: Text,
	/** Why a drafting agent gave no answer: it refused, or ended without a valid one. */
	refused: Text
});

/** What one write files, by model and verb: the parts it leaves out write nothing. */
type Filing = {
	readonly [
		C in
			| 'jurisdiction_change.create'
			| 'jurisdiction_change.update'
			| 'statutory_finding.create'
			| 'statutory_finding.update'
			| 'statutory_source.create'
			| 'statutory_source.update'
	]?: WriteInput<C>;
};

/**
 * Files one research agent's answer: its findings and sources, or the changes it drafted for one finding. One answer at
 * a time across every jurisdiction, so no two filings refuse each other's writes; a filing is a few reads and writes,
 * never an agent. A new finding, or a memo an agent completed, asks `statutory_research` for one
 * drafting agent per family it touches. A draft that changes nothing says why on its finding, and closes a finding of
 * that family alone: it was no drift. A finding whose drafts name only what is not published becomes a memo.
 */
export default automation({
	description: 'automations.statutory_filing.description',
	input: {
		code: { kind: 'text' },
		family: { kind: 'text' },
		finding: { kind: 'text', optional: true },
		answer: { kind: 'json' }
	},
	policies: ['configuration_execution'],
	concurrency: { max: 1 },
	// a write that lost a race to a person's edit, or a moment's failure, files the answer again
	retry: { attempts: 5, backoff: '10s' },
	run: function* (input, ctx) {
		const { code, family } = input;
		const { trigger } = ctx;
		// the research run whose agent gave this answer: its transcript is that run's
		const by = trigger.kind === 'system' ? trigger.by : undefined;
		const agentRun = by !== undefined && 'run' in by ? by.run : null;
		const researchRun = agentRun === null ? {} : { research_run_id: agentRun };
		const answer = yield* Schema.decodeUnknownEffect(Answer)(input.answer).pipe(
			Effect.mapError(
				() => new Refusal({ message: `${code}/${family}: not an answer a research agent gives.` })
			)
		);
		const held = yield* queryRows({
			...lawRead(ctx.query, [code]),
			statutory_finding: ctx.query.statutory_finding({
				name: 'row',
				where: { jurisdiction_code: { eq: code } },
				limit: 10000
			}),
			statutory_source: ctx.query.statutory_source({
				name: 'default',
				where: { jurisdiction_code: { eq: code } },
				limit: 10000
			})
		});
		const { jurisdiction_change: changes, statutory_finding: findings } = held;
		const law = lawsOf(held)(code, ctx.today);
		if (law === undefined)
			return yield* Effect.fail(new Refusal({ message: `${code}: unknown jurisdiction.` }));

		const targetOf = <I extends string>({
			id,
			revision
		}: {
			readonly id: I;
			readonly revision: number;
		}) => ({
			id,
			revision
		});
		const write = Effect.fnUntraced(function* (filing: Filing) {
			const {
				'jurisdiction_change.create': changed = [],
				'jurisdiction_change.update': grown = [],
				'statutory_finding.create': found = [],
				'statutory_finding.update': noted = [],
				'statutory_source.create': opened = [],
				'statutory_source.update': moved = []
			} = filing;
			const writes = [
				...(changed.length === 0 ? [] : [ctx.create.jurisdiction_change(changed)]),
				...(grown.length === 0 ? [] : [ctx.update.jurisdiction_change(grown)]),
				...(found.length === 0 ? [] : [ctx.create.statutory_finding(found)]),
				...(noted.length === 0 ? [] : [ctx.update.statutory_finding(noted)]),
				...(opened.length === 0 ? [] : [ctx.create.statutory_source(opened)]),
				...(moved.length === 0 ? [] : [ctx.update.statutory_source(moved)])
			];
			if (writes.length === 0) return [];
			// a retried run answers a write it already committed from that commit, and makes one it did not
			const written = yield* ctx.transaction(writes, {
				key: `${ctx.trigger.id}:${Hash.string(stableJson(filing))}`
			});
			if (written.kind !== 'committed')
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${family}: the write was held for approval.` })
				);
			return written.records;
		});

		const finding = text(input.finding);
		if (finding !== null) {
			const instrument = findings.find((row) => row.id === finding);
			if (instrument === undefined)
				return yield* Effect.fail(
					new Refusal({ message: `${code}/${finding}: statutory finding not found.` })
				);
			// HR may have decided this finding while another family was being researched.
			if (instrument.status !== 'PROPOSED') return;
			const lacked = text(instrument.missing);
			const mine = changes.filter((row) => row.finding_id?.id === finding);
			const { planned, skipped, undated } = planChanges({
				family,
				chain: changes.filter(standing).map((row) => ({
					id: row.id,
					effective_from: row.effective_from,
					patch: row.law
				})),
				drafted: mine,
				known: changes.filter((row) => row.finding_id !== null && row.finding_id.id !== finding),
				reported: answer.changes ?? []
			});
			// one change per date under a finding: a later family's patch joins the row its date already has
			const drafted = new Map<string, (typeof mine)[number]>(
				mine.map((row) => [row.effective_from, row])
			);
			const fresh = planned.filter((patch) => !drafted.has(patch.effective_from));
			const grown = planned.flatMap((patch) => {
				const row = drafted.get(patch.effective_from);
				return row === undefined ? [] : [{ target: targetOf(row), law: patch.law }];
			});
			const refused = text(answer.refused);
			// a change of law always has its date: what the source does not date, or give, is still to be published
			const unpublished = text(answer.missing);
			const missing = [
				...undated.map((change) => `The date of effect of ${change}`),
				...(unpublished === null ? [] : [unpublished])
			];
			const unchanged = refused === null && planned.length === 0 && missing.length === 0;
			// nothing of the finding can be drafted yet: it waits as a memo, until a sibling's draft has something to file
			const waits =
				refused === null && planned.length === 0 && mine.length === 0 && missing.length > 0;
			const noted = [
				...(planned.length > 0 && lacked !== null ? [`Still missing: ${lacked}`] : []),
				...(waits || missing.length === 0 ? [] : [`Still missing, ${code}/${family}:`, ...missing]),
				...(refused === null ? [] : [`Not drafted, ${code}/${family}: ${refused}`]),
				...(unchanged
					? [
							`No change, ${code}/${family}: ${
								text(answer.notes) ??
								(skipped.length === 0
									? 'the instrument sets no value of this family.'
									: `the law already holds, or does not take, ${skipped.join(', ')}.`)
							}`
						]
					: [])
			];
			// a finding of this family alone that drafts no change is no drift: it closes, saying why
			const closes =
				unchanged &&
				mine.length === 0 &&
				lacked === null &&
				instrument.families.every((name) => name === family);
			yield* write({
				'jurisdiction_change.create': fresh.map(({ effective_from, law }) => ({
					effective_from: PlainDate.unsafe(effective_from),
					law,
					finding_id: instrument.id,
					jurisdiction_code: code
				})),
				'jurisdiction_change.update': grown.map(({ target, law }) => ({ target, set: { law } })),
				...(noted.length === 0 && !waits
					? {}
					: {
							'statutory_finding.update': [
								{
									target: targetOf(instrument),
									set: {
										...(noted.length === 0
											? {}
											: {
													notes: [text(instrument.notes), ...noted]
														.filter((line) => line !== null)
														.join('\n')
												}),
										...(waits
											? {
													missing: [lacked, ...missing].filter((line) => line !== null).join('\n')
												}
											: planned.length > 0 && lacked !== null
												? { missing: null }
												: {}),
										...(closes ? { status: 'REJECTED' as const } : {})
									}
								}
							]
						})
			});
			return;
		}

		// each finding proposed asks one drafting agent per family it touches, all at once
		const ask = Effect.fnUntraced(function* (
			proposed: readonly {
				readonly id: string;
				readonly fit: string;
				readonly families: readonly string[];
			}[]
		) {
			for (const { id, fit, families } of proposed) {
				if (fit === 'STRUCTURAL') continue;
				for (const touched of families)
					yield* ctx.schedule(
						'statutory_research',
						{ code, family: touched, finding: id },
						{ key: `statutory_research:${id}:${touched}` }
					);
			}
		});
		const others = (row: { readonly research_run_id: string | null }) =>
			agentRun === null || row.research_run_id !== agentRun;
		// an earlier attempt of this run filed its findings: what is left is to ask for their drafts
		const filed = findings.filter((row) => !others(row));
		if (filed.length > 0) return yield* ask(filed);
		// what it filed of sources alone is filed again from the same reads: those writes answer from their commits
		const kept = held.statutory_source.filter(others);
		const live = kept.filter((row) => row.status === 'ACTIVE');
		// an activated replacement takes over from the page it replaces
		const moved = new Set(live.map((row) => row.replaces_url));
		const retired = live.filter((row) => moved.has(row.url));
		const bootstrapped = referenceSources(
			FAMILIES.flatMap((name) => law.rows[name]),
			kept.map((row) => row.url),
			code
		);
		const { fresh, completed, merged } = sortFindings(
			answer.findings ?? [],
			findings.map((row) => ({ ...row, missing: text(row.missing) }))
		);
		const recorded = new Set([
			...kept.map((row) => row.url),
			...bootstrapped.map((row) => row.url)
		]);
		const proposedSources = new Map(
			(answer.new_sources ?? [])
				.filter((row) => !recorded.has(row.url) && URL.canParse(row.url))
				.map((row) => [row.url, row])
		);
		// a run mints the same ids on every attempt: what it creates is named before it is written
		const born = fresh.map((row) => ({ ...row, id: new_id('statutory_finding') }));
		const opened = bootstrapped.map((row) => ({ ...row, id: new_id('statutory_source') }));
		const onFile = new Map<string, (typeof findings)[number]>(findings.map((row) => [row.id, row]));
		// what the reads decide is one write: retired pages, findings and their sources
		const written = yield* write({
			'statutory_source.update': retired.map((row) => ({
				target: targetOf(row),
				set: { status: 'RETIRED' as const }
			})),
			'statutory_finding.create': born.map((row) => ({
				...row,
				summary: row.summary ?? null,
				source_quote: row.source_quote ?? null,
				notes: row.notes ?? null,
				jurisdiction_code: code,
				...researchRun
			})),
			'statutory_finding.update': [
				...merged.flatMap(([id, source_urls]) => {
					const row = onFile.get(id);
					return row === undefined ? [] : [{ target: targetOf(row), set: { source_urls } }];
				}),
				// a memo whose missing part is out is proposed as the finding that completes it
				...completed.flatMap(([id, { notes, summary, announced_on, source_quote, ...row }]) => {
					const memo = onFile.get(id);
					return memo === undefined
						? []
						: [
								{
									target: targetOf(memo),
									set: {
										...row,
										...(summary == null ? {} : { summary }),
										...(announced_on === null ? {} : { announced_on }),
										...(source_quote == null ? {} : { source_quote }),
										notes: [text(memo.notes), text(notes)]
											.filter((line) => line !== null)
											.join('\n'),
										missing: null,
										check_by: null,
										...researchRun
									}
								}
							];
				})
			],
			'statutory_source.create': [
				...opened.map(({ id, title, url }) => ({
					id,
					title,
					url,
					jurisdiction_code: code,
					origin: 'REFERENCE' as const,
					...researchRun
				})),
				...[...proposedSources.values()].map((row) => ({
					...row,
					jurisdiction_code: code,
					origin: 'AGENT' as const,
					...researchRun
				}))
			]
		});
		// a new row starts proposed: an official citation the law already carries needs no second review, so it is
		// activated at the revision its creation answered
		const official = new Set(opened.flatMap((row) => (row.status === 'ACTIVE' ? [row.id] : [])));
		yield* write({
			'statutory_source.update': written.flatMap((row) =>
				row.model === 'statutory_source' && official.has(row.id)
					? [{ target: targetOf(row), set: { status: 'ACTIVE' as const } }]
					: []
			)
		});
		yield* ask([...born, ...completed.map(([id, row]) => ({ ...row, id }))]);
	}
});
