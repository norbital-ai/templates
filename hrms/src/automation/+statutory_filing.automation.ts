import { automation, new_id } from '@norbital-ai/fuselage';
import { Effect, Hash, Schema } from 'effect';
import type { JsonObject } from '../lib/contracts.js';
import { lawRead, lawsOf, standing } from '../data/model/jurisdiction/service/law.js';
import { objectValue, queryRows, valueText } from '../lib/reads.js';
import { isJsonObject, jsonObject, Refusal, stableJson, type Json } from '../lib/foundation.js';
import {
	FAMILIES,
	planChanges,
	referenceSources,
	sortFindings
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
const text = (value: Json | undefined): string | null =>
	typeof value === 'string' && value !== '' ? value : null;
const textsOf = (value: Json | undefined): readonly string[] =>
	Array.isArray(value) ? value.map(String) : [];
/** The finding a change was filed under, read plain or with its status. */
const findingOf = (row: JsonObject): string | null =>
	isJsonObject(row.finding_id) ? String(row.finding_id.id) : text(row.finding_id);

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
		const lawQuery = lawRead([code]);
		const held = yield* queryRows(ctx.query, {
			...lawQuery,
			jurisdiction_change: {
				...lawQuery.jurisdiction_change,
				fields: [...lawQuery.jurisdiction_change.fields, 'revision']
			},
			statutory_finding: { where: { jurisdiction_code: { eq: code } }, limit: 10000 },
			statutory_source: { where: { jurisdiction_code: { eq: code } }, limit: 10000 }
		});
		const law = lawsOf(held)(code, ctx.today);
		if (law === undefined)
			return yield* Effect.fail(new Refusal({ message: `${code}: unknown jurisdiction.` }));
		const changes = held.jurisdiction_change ?? [];
		const findings = held.statutory_finding ?? [];
		const sources = held.statutory_source ?? [];

		const targetOf = (row: JsonObject) => ({ id: row.id ?? null, revision: row.revision ?? null });
		const write = Effect.fnUntraced(function* (acts: JsonObject) {
			if (Object.keys(acts).length === 0) return [];
			// a retried run answers an act it already committed from that commit, and makes one it did not
			const written = yield* ctx.act(acts, {
				key: `${ctx.trigger.id}:${Hash.string(stableJson(acts))}`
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
			const patchOf = (row: JsonObject) => ({
				effective_from: valueText(row, 'effective_from'),
				law: objectValue(row.law)
			});
			const mine = changes.filter((row) => findingOf(row) === finding);
			const { planned, skipped, undated } = planChanges({
				family,
				chain: changes.filter(standing).map((row) => ({
					id: valueText(row, 'id'),
					effective_from: valueText(row, 'effective_from'),
					patch: objectValue(row.law)
				})),
				drafted: mine.map(patchOf),
				known: changes
					.filter((row) => findingOf(row) !== null && findingOf(row) !== finding)
					.map(patchOf),
				reported: answer.changes ?? []
			});
			// one change per date under a finding: a later family's patch joins the row its date already has
			const drafted = new Map(mine.map((row) => [valueText(row, 'effective_from'), row]));
			const fresh = planned.filter((patch) => !drafted.has(patch.effective_from));
			const grown = planned.flatMap((patch) => {
				const row = drafted.get(patch.effective_from);
				return row === undefined ? [] : [{ target: targetOf(row), law: patch.law }];
			});
			const refused = text(answer.refused ?? null);
			// a change of law always has its date: what the source does not date, or give, is still to be published
			const unpublished = text(answer.missing ?? null);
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
								text(answer.notes ?? null) ??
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
				textsOf(instrument.families).every((name) => name === family);
			yield* write({
				...(fresh.length === 0
					? {}
					: {
							'jurisdiction_change.create': fresh.map((patch) => ({
								...patch,
								finding_id: finding,
								jurisdiction_code: code
							}))
						}),
				...(grown.length === 0
					? {}
					: {
							'jurisdiction_change.update': grown.map(({ target, law }) => ({
								target,
								set: { law }
							}))
						}),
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
										...(closes ? { status: 'REJECTED' } : {})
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
		const others = (row: JsonObject) => agentRun === null || row.research_run_id !== agentRun;
		// an earlier attempt of this run filed its findings: what is left is to ask for their drafts
		const filed = findings.filter((row) => !others(row));
		if (filed.length > 0)
			return yield* ask(
				filed.map((row) => ({
					id: valueText(row, 'id'),
					fit: valueText(row, 'fit'),
					families: textsOf(row.families)
				}))
			);
		// what it filed of sources alone is filed again from the same reads: those acts answer from their commits
		const kept = sources.filter(others);
		const live = kept.filter((row) => row.status === 'ACTIVE');
		// an activated replacement takes over from the page it replaces
		const moved = new Set(live.map((row) => row.replaces_url));
		const active = live.filter((row) => !moved.has(row.url));
		const bootstrapped = referenceSources(
			FAMILIES.flatMap((name) => law.rows[name]),
			kept.map((row) => valueText(row, 'url')),
			code
		);
		const { fresh, completed, merged } = sortFindings(
			answer.findings ?? [],
			findings.flatMap((row) => {
				const status = valueText(row, 'status');
				return status === 'PROPOSED' || status === 'CONFIRMED' || status === 'REJECTED'
					? [
							{
								id: valueText(row, 'id'),
								instrument_key: valueText(row, 'instrument_key'),
								status,
								missing: text(row.missing),
								families: textsOf(row.families),
								source_urls: textsOf(row.source_urls)
							}
						]
					: [];
			})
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
		const onFile = new Map(findings.map((row) => [valueText(row, 'id'), row]));
		// what the reads decide is one write: retired pages, findings, their sources, and each active source checked
		const written = yield* write({
			...(live.length === 0
				? {}
				: {
						'statutory_source.update': [
							...live
								.filter((row) => moved.has(row.url))
								.map((row) => ({ target: targetOf(row), set: { status: 'RETIRED' } })),
							// every active source records this check
							...active.map((row) => ({
								target: targetOf(row),
								set: { status: 'ACTIVE', last_checked_on: ctx.today }
							}))
						]
					}),
			...(born.length === 0
				? {}
				: {
						'statutory_finding.create': born.map((row) =>
							jsonObject({ ...row, jurisdiction_code: code, ...researchRun })
						)
					}),
			...(merged.length + completed.length === 0
				? {}
				: {
						'statutory_finding.update': [
							...merged.map(([id, source_urls]) => ({
								target: targetOf(onFile.get(id) ?? {}),
								set: { source_urls }
							})),
							// a memo whose missing part is out is proposed as the finding that completes it
							...completed.map(([id, { notes, ...row }]) => {
								const memo: JsonObject = onFile.get(id) ?? {};
								return {
									target: targetOf(memo),
									set: jsonObject({
										...Object.fromEntries(Object.entries(row).filter(([, value]) => value != null)),
										notes: [text(memo.notes), text(notes ?? null)]
											.filter((line) => line !== null)
											.join('\n'),
										missing: null,
										check_by: null,
										...researchRun
									})
								};
							})
						]
					}),
			...(opened.length + proposedSources.size === 0
				? {}
				: {
						'statutory_source.create': [
							...opened.map(({ id, title, url }) =>
								jsonObject({
									id,
									title,
									url,
									jurisdiction_code: code,
									origin: 'REFERENCE',
									...researchRun
								})
							),
							...[...proposedSources.values()].map((row) =>
								jsonObject({
									...row,
									jurisdiction_code: code,
									origin: 'AGENT',
									...researchRun
								})
							)
						]
					})
		});
		// a new row starts proposed: an official citation the law already carries needs no second review, so it is
		// activated at the revision its creation answered
		const revisions = new Map(written.map((row) => [String(row.id), row.revision]));
		const activated = opened.filter((row) => row.status === 'ACTIVE');
		yield* write(
			activated.length === 0
				? {}
				: {
						'statutory_source.update': activated.map(({ id }) => ({
							target: { id, revision: revisions.get(id) ?? null },
							set: { status: 'ACTIVE', last_checked_on: ctx.today }
						}))
					}
		);
		yield* ask([...born, ...completed.map(([id, row]) => ({ ...row, id }))]);
	}
});
