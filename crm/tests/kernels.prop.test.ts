import { describe, expect, it } from '@effect/vitest';
import { Schema } from 'effect';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { activitySlices } from '../src/lib/activity-timeline.js';
import { extractCalendarEvent, participantEmails } from '../src/lib/calendar.js';
import {
	buildEvidence,
	EXTRACTION_ATTEMPTS,
	MAX_EVIDENCE_FILES,
	MAX_SINGLE_MODE_FILES,
	retryAt
} from '../src/lib/evidence.js';
import { markManual, mergeGenerated } from '../src/lib/extracted.js';
import { leadFollowUps, reminderFor, reminderStep } from '../src/lib/follow-ups.js';
import { companyKey, domainOf, planLeads } from '../src/lib/leads.js';
import { newestOf, selectBatch } from '../src/lib/message-import.js';
import { apolloSteps, bullets, planCohortEnrolment } from '../src/lib/outreach.js';
import { assembleResearch, parseResearch } from '../src/lib/research.js';
import { evidentJob, route, ROUTING_LIMITS } from '../src/lib/routing.js';
import { cosine, enrol, recognise, suggest } from '../src/lib/voice.js';
import { idOf, nativeId, ofKind } from './workspace.js';

const SEED = 20261001;
const RUNS = 50;

const REMINDER_STEPS = ['none', 'before', 'due', 'overdue', 'escalated'] as const;
const REMINDER_OFFSETS = ['-1d', '0d', '1d', '3d'] as const;

const Token = Schema.String.pipe(
	Schema.check(Schema.isMinLength(1)),
	Schema.check(Schema.isMaxLength(16))
);
const AlphaWord = Schema.Literals([
	'harbour',
	'quay',
	'dock',
	'lumen',
	'meridian',
	'atlas',
	'vanguard'
]);
const LegalSuffix = Schema.Literals([
	'Pte Ltd',
	'Pte. Ltd.',
	'Private Limited',
	'Inc.',
	'LLC',
	'Sdn. Bhd.',
	'Corp'
]);
const DayOffset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 }));
const ReminderState = Schema.Literals(REMINDER_STEPS);
const ReminderOffsetSchema = Schema.Literals(REMINDER_OFFSETS);
const Confidence = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));

const isoDay = (offset: number): PlainDate => {
	const d = new Date(Date.UTC(2026, 9, 1 + offset));
	return PlainDate.unsafe(d.toISOString().slice(0, 10));
};

const companyId = Schema.decodeUnknownSync(idOf('companies'));
const contactId = Schema.decodeUnknownSync(idOf('contacts'));
const decodeFile = Schema.decodeUnknownSync(
	ofKind({ kind: 'file', accept: ['*/*'], max: '20MiB' })
);

type TermItem = {
	readonly term: string;
	readonly meaning: string;
	readonly origin?: 'generated' | 'manual' | null;
	readonly sources?: readonly string[] | null;
};

describe('leads kernel properties', () => {
	it.prop(
		'companyKey is idempotent and invariant to case and trailing legal suffixes',
		{ word: AlphaWord, second: AlphaWord, suffix: LegalSuffix },
		({ word, second, suffix }) => {
			const base = `${word} ${second}`;
			const k = companyKey(base);
			expect(companyKey(k)).toBe(k);
			expect(companyKey(`${base.toUpperCase()} ${suffix}`)).toBe(k);
			expect(companyKey(`  ${word}   ${second}   ${suffix}  `)).toBe(k);
		},
		{ arbitrary: { seed: SEED, runs: RUNS } }
	);

	it.prop(
		'domainOf normalizes scheme, www prefix, port, path, and case idempotently',
		{
			label: AlphaWord,
			tld: Schema.Literals(['com', 'sg', 'test', 'io']),
			withWww: Schema.Boolean,
			withHttps: Schema.Boolean,
			upper: Schema.Boolean
		},
		({ label, tld, withWww, withHttps, upper }) => {
			const host = `${withWww ? 'www.' : ''}${label}.${tld}`;
			const raw = `${withHttps ? 'https://' : ''}${upper ? host.toUpperCase() : host}/about?q=1`;
			const normalized = domainOf(raw);
			expect(normalized).toBe(`${label}.${tld}`);
			expect(domainOf(normalized)).toBe(normalized);
		},
		{ arbitrary: { seed: SEED + 1, runs: RUNS } }
	);

	it.prop(
		'planLeads deduplicates companies by domain/key and contacts by email with exact count conservation',
		{
			leads: Schema.Array(
				Schema.Struct({
					word: AlphaWord,
					suffix: Schema.NullOr(LegalSuffix),
					hasDomain: Schema.Boolean,
					contactIdx: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))
				})
			).pipe(Schema.check(Schema.isMaxLength(20)))
		},
		({ leads }) => {
			const rows = leads.map((item) => ({
				company: item.suffix === null ? item.word : `${item.word} ${item.suffix}`,
				domain: item.hasDomain ? `${item.word}.test` : null,
				website: null,
				industry: null,
				full_name: `Person ${item.contactIdx}`,
				job_title: null,
				email: `p${item.contactIdx}@${item.word}.test`,
				phone: null
			}));
			const plan = planLeads(
				rows,
				{ companies: [], emails: new Set() },
				{ source: 'csv', owner: null }
			);

			const keys = plan.companies.map((c) => companyKey(c.name));
			expect(new Set(keys).size).toBe(keys.length);
			const domains = plan.companies.flatMap((c) => (c.domain === null ? [] : [c.domain]));
			expect(new Set(domains).size).toBe(domains.length);

			const createdEmails = [
				...plan.companies.flatMap((c) => c.contacts.map((p) => p.email)),
				...plan.contacts.map((p) => p.email)
			].filter((e): e is string => e !== null);
			expect(new Set(createdEmails).size).toBe(createdEmails.length);
			expect(createdEmails.length + plan.skipped).toBe(rows.length);
		},
		{ arbitrary: { seed: SEED + 2, runs: RUNS } }
	);
});

describe('follow-ups kernel properties', () => {
	it.prop(
		'reminderFor and reminderStep are idempotent once applied and strictly advance the ladder',
		{ dueOff: DayOffset, todayOff: DayOffset, last: ReminderState, offset: ReminderOffsetSchema },
		({ dueOff, todayOff, last, offset }) => {
			const due = isoDay(dueOff);
			const today = isoDay(todayOff);
			const next = reminderFor(due, today, last);
			if (next !== null) {
				expect(REMINDER_STEPS.indexOf(next)).toBeGreaterThan(REMINDER_STEPS.indexOf(last));
				expect(reminderFor(due, today, next)).toBeNull();
			}
			const stepped = reminderStep(offset, last);
			if (stepped !== null) {
				expect(REMINDER_STEPS.indexOf(stepped)).toBeGreaterThan(REMINDER_STEPS.indexOf(last));
				expect(reminderStep(offset, stepped)).toBeNull();
			}
		},
		{ arbitrary: { seed: SEED + 3, runs: RUNS } }
	);

	it.prop(
		'leadFollowUps never schedules in the past and never duplicates an open follow-up',
		{
			todayOff: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 50 })),
			items: Schema.Array(
				Schema.Struct({
					idIndex: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })),
					cadence: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
					touchOff: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }))),
					hasOpen: Schema.Boolean
				})
			).pipe(Schema.check(Schema.isMaxLength(9)))
		},
		({ todayOff, items }) => {
			const seen = new Set<number>();
			const unique = items.filter((item) => {
				if (seen.has(item.idIndex)) return false;
				seen.add(item.idIndex);
				return true;
			});
			const today = isoDay(todayOff);
			const leads = unique.map((item) => ({
				id: companyId(`0b000000-0000-4000-8000-00000000000${item.idIndex}`),
				name: `Co ${item.idIndex}`,
				owner: null,
				follow_up_days: item.cadence
			}));
			const lastTouch = new Map<(typeof leads)[number]['id'], Instant>();
			const open = new Set<(typeof leads)[number]['id']>();
			for (let i = 0; i < unique.length; i++) {
				const u = unique[i];
				const lead = leads[i];
				if (u === undefined || lead === undefined) continue;
				if (u.hasOpen) open.add(lead.id);
				if (u.touchOff !== null) {
					lastTouch.set(lead.id, Instant.unsafe(`${isoDay(u.touchOff)}T02:00:00Z`));
				}
			}
			const planned = leadFollowUps(leads, lastTouch, open, today, 'Asia/Singapore');
			expect(planned.length).toBe(leads.filter((l) => !open.has(l.id)).length);
			for (const task of planned) {
				expect(task.company != null && open.has(task.company)).toBe(false);
				expect(task.due_on >= today).toBe(true);
			}
		},
		{ arbitrary: { seed: SEED + 4, runs: RUNS } }
	);
});

describe('extracted provenance kernel properties', () => {
	it.prop(
		'mergeGenerated always preserves manual items and strips unverified source citations',
		{
			manualKeys: Schema.Array(AlphaWord).pipe(Schema.check(Schema.isMaxLength(5))),
			genItems: Schema.Array(
				Schema.Struct({
					key: AlphaWord,
					val: Token,
					sources: Schema.Array(Schema.Literals(['s1', 's2', 'hallucinated'])).pipe(
						Schema.check(Schema.isMaxLength(4))
					)
				})
			).pipe(Schema.check(Schema.isMaxLength(8)))
		},
		({ manualKeys, genItems }) => {
			const uniqueManual: TermItem[] = [...new Set(manualKeys)].map((k) => ({
				term: k,
				meaning: `manual:${k}`,
				origin: 'manual',
				sources: ['s1']
			}));
			const generated: TermItem[] = genItems.map((g) => ({
				term: g.key,
				meaning: `gen:${g.val}`,
				origin: 'generated',
				sources: [...g.sources]
			}));
			const cited = new Set(['s1', 's2']);
			const merged =
				mergeGenerated<TermItem>(uniqueManual, generated, (item) => item.term, cited) ?? [];

			for (const manual of uniqueManual) {
				const found = merged.find((item) => item.term.toLowerCase() === manual.term.toLowerCase());
				expect(found).toEqual(manual);
			}
			for (const item of merged) {
				if (item.origin === 'generated') {
					for (const src of item.sources ?? []) expect(cited.has(src)).toBe(true);
				}
			}
			const edited = markManual<TermItem>(
				[...merged, { term: 'new-term', meaning: 'by human' }],
				merged
			);
			expect(edited?.at(-1)?.origin).toBe('manual');
		},
		{ arbitrary: { seed: SEED + 5, runs: RUNS } }
	);
});

describe('outreach kernel properties', () => {
	it.prop(
		'bullets includes only kept projects in ascending rank order and apolloSteps yields non-negative waits',
		{
			projects: Schema.Array(
				Schema.Struct({
					summary: AlphaWord,
					rank: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
					status: Schema.Literals(['proposed', 'kept', 'discarded'])
				})
			).pipe(Schema.check(Schema.isMaxLength(10))),
			offsets: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 }))).pipe(
				Schema.check(Schema.isMinLength(1)),
				Schema.check(Schema.isMaxLength(6))
			)
		},
		({ projects, offsets }) => {
			const kept = projects.filter((p) => p.status === 'kept').sort((a, b) => a.rank - b.rank);
			const text = bullets(projects);
			expect(text === '' ? [] : text.split('\n')).toHaveLength(kept.length);
			for (const item of kept) expect(text).toContain(`- ${item.summary}`);

			const steps = offsets.map((day_offset, i) => ({
				day_offset,
				channel: i % 2 === 0 ? ('email' as const) : ('call' as const),
				subject: 'Hi {{company}} <script>',
				body: 'Hello {{first_name}} & {{potential_projects}}'
			}));
			const apollo = apolloSteps(steps, {
				sender_name: 'Alex',
				projects_variable: '{{potential_projects}}'
			});
			expect(apollo).toHaveLength(steps.length);
			let sumWaits = 0;
			for (const step of apollo) {
				expect(step.wait_time).toBeGreaterThanOrEqual(0);
				sumWaits += step.wait_time;
				for (const touch of step.emailer_touches ?? []) {
					expect(touch.emailer_template.body_html).not.toContain('<script>');
				}
			}
			expect(sumWaits).toBe(Math.max(...offsets));
		},
		{ arbitrary: { seed: SEED + 6, runs: RUNS } }
	);

	it.prop(
		'planCohortEnrolment emits one entry per company and respects active-cohort exclusivity',
		{
			flags: Schema.Array(
				Schema.Struct({
					active: Schema.Boolean,
					hasContact: Schema.Boolean,
					hasPrimary: Schema.Boolean
				})
			).pipe(Schema.check(Schema.isMaxLength(8)))
		},
		({ flags }) => {
			const companies = flags.map((_, i) => ({
				id: companyId(`019b76da-000${i + 1}-7000-8000-000000000001`)
			}));
			const contacts = flags.flatMap((f, i) => {
				const cid = companies[i]?.id;
				if (!f.hasContact || cid === undefined) return [];
				return [
					{
						id: contactId(`019b76da-001${i + 1}-7000-8000-000000000011`),
						full_name: `Contact ${i}`,
						email: `c${i}@co.test`,
						company_id: cid,
						is_primary: f.hasPrimary,
						company_signatory: false
					}
				];
			});
			const memberships = flags.flatMap((f, i) => {
				const cid = companies[i]?.id;
				return f.active && cid !== undefined ? [{ company: cid, cohort: { name: `C${i}` } }] : [];
			});
			const plan = planCohortEnrolment(companies, contacts, memberships);
			expect(plan).toHaveLength(companies.length);
			for (let i = 0; i < flags.length; i++) {
				const flag = flags[i];
				const row = plan[i];
				if (flag === undefined || row === undefined) continue;
				if (flag.active) expect(row.lead.kind).toBe('in_cohort');
				else if (!flag.hasContact) expect(row.lead.kind).toBe('no_contact');
				else expect(row.lead.kind).toBe('joins');
			}
		},
		{ arbitrary: { seed: SEED + 7, runs: RUNS } }
	);
});

describe('routing kernel properties', () => {
	it.prop(
		'route never leaks cross-company projects and never lets a disabled classifier produce useful/ignored',
		{
			disabled: Schema.Boolean,
			relevance: Schema.Literals(['useful', 'ignored']),
			relConf: Confidence,
			projConf: Confidence,
			hasContact: Schema.Boolean,
			injectedForeignProject: Schema.Boolean
		},
		({ disabled, relevance, relConf, projConf, hasContact, injectedForeignProject }) => {
			const companies = [
				{ id: 'c1', name: 'Harbour' },
				{ id: 'c2', name: 'Quay' }
			];
			const projects = [
				{ id: 'p1', name: 'Portal', company_id: 'c1', status: 'in_delivery' },
				{ id: 'p2', name: 'Depot', company_id: 'c2', status: 'in_delivery' }
			];
			const contact = hasContact ? { id: 'k1', company_id: 'c1' } : null;
			const outcome = route({
				classifier: disabled
					? { kind: 'disabled' }
					: {
							kind: 'ok',
							reading: {
								relevance: { choice: relevance, confidence: relConf / 100 },
								company: { choice: 'c1', confidence: 0.95 },
								project: {
									choice: injectedForeignProject ? 'p2' : 'p1',
									confidence: projConf / 100
								},
								needs_update: { noul: 0 }
							}
						},
				contact,
				evident: undefined,
				companies,
				projects,
				directoryComplete: true
			});

			if (disabled) {
				expect(outcome.kind).toBe('classifierOff');
				expect(outcome.classification).toBe('ignored');
				expect(outcome.classified_by).toBe('hard_filter');
				return;
			}
			if (outcome.company !== null && outcome.project_id !== null) {
				const proj = projects.find((p) => p.id === outcome.project_id);
				expect(proj?.company_id).toBe(outcome.company);
			}
			if (relevance === 'ignored' && relConf / 100 >= ROUTING_LIMITS.sure) {
				expect(outcome.classification).toBe('ignored');
			}
			const customerId: string = 'c1';
			expect(evidentJob('Portal kickoff', customerId, projects)).toEqual(projects[0]);
		},
		{ arbitrary: { seed: SEED + 8, runs: RUNS } }
	);
});

describe('evidence kernel properties', () => {
	it.prop(
		'buildEvidence deduplicates files, filters readable MIME types, caps at MAX_EVIDENCE_FILES, and selects inferMode accurately',
		{
			fileCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 45 })),
			duplicateIds: Schema.Boolean
		},
		({ fileCount, duplicateIds }) => {
			const attachments = Array.from({ length: fileCount }, (_, i) =>
				decodeFile({
					id: duplicateIds ? `f-${i % 10}` : `f-${i}`,
					name: `doc-${i}.pdf`,
					mime: i % 5 === 0 ? 'application/zip' : 'application/pdf',
					size: 100
				})
			);
			const built = buildEvidence({
				activities: [
					{
						id: 'a1',
						occurred_at: '2026-10-01T00:00:00Z',
						subject: 'Brief',
						detail: 'Details',
						notes: null,
						attachments
					}
				],
				recordings: [],
				documents: []
			});
			expect(built.files.length).toBeLessThanOrEqual(MAX_EVIDENCE_FILES);
			expect(new Set(built.files.map((f) => f.id)).size).toBe(built.files.length);
			for (const file of built.files) expect(file.mime).toBe('application/pdf');
			expect(built.inferMode).toBe(built.files.length > MAX_SINGLE_MODE_FILES ? 'multi' : 'single');
			expect(built.cited.has('a1')).toBe(true);
		},
		{ arbitrary: { seed: SEED + 9, runs: RUNS } }
	);

	it('buildEvidence sends files over 20 MiB together to the multi mode', () => {
		const heavy = buildEvidence({
			activities: [],
			recordings: [],
			documents: ['h1', 'h2'].map((id) => ({
				id,
				title: id,
				markdown_body: null,
				attachment: decodeFile({
					id,
					name: `${id}.pdf`,
					mime: 'application/pdf',
					size: 11 * 1024 * 1024
				})
			}))
		});
		expect(heavy.inferMode).toBe('multi');
	});

	it.prop(
		'retryAt strictly increases with attempt and returns null once attempts are exhausted',
		{ attempt: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })) },
		({ attempt }) => {
			const now = Instant.make('2026-10-01T00:00:00Z');
			const at = retryAt(now, attempt, EXTRACTION_ATTEMPTS);
			if (attempt >= EXTRACTION_ATTEMPTS) {
				expect(at).toBeNull();
			} else {
				expect(at).not.toBeNull();
				if (at !== null) {
					expect(Date.parse(at)).toBeGreaterThan(Date.parse(now));
					if (attempt + 1 < EXTRACTION_ATTEMPTS) {
						const next = retryAt(now, attempt + 1, EXTRACTION_ATTEMPTS);
						expect(next).not.toBeNull();
						if (next !== null) expect(Date.parse(next)).toBeGreaterThan(Date.parse(at));
					}
				}
			}
		},
		{ arbitrary: { seed: SEED + 10, runs: RUNS } }
	);
});

describe('timeline, import, voice, calendar, and research properties', () => {
	it.prop(
		'activitySlices deduplicates IDs and partitions all messages without dropping any',
		{
			minutes: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 }))).pipe(
				Schema.check(Schema.isMinLength(1)),
				Schema.check(Schema.isMaxLength(15))
			)
		},
		({ minutes }) => {
			const sourceUser = nativeId('sys_user', '019b76da-0001-7000-8000-000000000099');
			const rows = minutes.map((m, i) => ({
				id: nativeId(
					'activities',
					`019b76da-${String(i + 1).padStart(4, '0')}-7000-8000-000000000001`
				),
				kind: 'message' as const,
				subject: `Message ${i}`,
				occurred_at: Instant.unsafe(new Date(Date.UTC(2026, 9, 1, 0, m)).toISOString()),
				source_key: 'wa',
				source_user: sourceUser,
				thread_key: 't1',
				project_id: null
			}));
			const slices = activitySlices([...rows, ...rows.slice(0, 1)]);
			const flattened = slices.flatMap((s) => s.messages.map((m) => m.id));
			expect(new Set(flattened).size).toBe(rows.length);
			expect(flattened).toHaveLength(rows.length);
		},
		{ arbitrary: { seed: SEED + 11, runs: RUNS } }
	);

	it.prop(
		'selectBatch excludes taken IDs, respects batch bound, and returns ascending seq',
		{
			seqs: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).pipe(
				Schema.check(Schema.isMaxLength(20))
			),
			batch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))
		},
		({ seqs, batch }) => {
			const unique = [...new Set(seqs)].sort((a, b) => a - b);
			const rows = unique.map((seq) => ({
				id: `m-${seq}`,
				seq,
				source_at: new Date(Date.UTC(2026, 9, 1, 0, seq)).toISOString(),
				created_at: new Date(Date.UTC(2026, 9, 1, 0, seq)).toISOString()
			}));
			const taken = new Set(rows.filter((_, i) => i % 3 === 0).map((r) => r.id));
			const picked = selectBatch(rows, [newestOf(rows, 4)], taken, batch);
			expect(picked.length).toBeLessThanOrEqual(batch);
			for (let i = 0; i < picked.length; i++) {
				const curr = picked[i];
				const prev = picked[i - 1];
				if (curr === undefined) continue;
				expect(taken.has(curr.id)).toBe(false);
				if (prev !== undefined) expect(curr.seq).toBeGreaterThan(prev.seq);
			}
		},
		{ arbitrary: { seed: SEED + 12, runs: RUNS } }
	);

	it.prop(
		'voice cosine stays in [-1, 1], enrol produces unit vectors, and suggest/recognise are order-invariant',
		{
			a: Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 })),
			b: Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 })),
			c: Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 })),
			d: Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 }))
		},
		({ a, b, c, d }) => {
			const v1 = [a, b, 1, 0];
			const v2 = [c, d, 0, 1];
			const sim = cosine(v1, v2);
			expect(sim).toBeGreaterThanOrEqual(-1.000001);
			expect(sim).toBeLessThanOrEqual(1.000001);

			const enrolled = enrol(null, 0, v1);
			expect(Math.hypot(...enrolled)).toBeCloseTo(1, 5);
			const updated = enrol(enrolled, 1, v2);
			const norm = Math.hypot(...updated);
			if (norm > 0) expect(norm).toBeCloseTo(1, 5);

			const profiles = [
				{ id: 'p1', name: 'A', embedding: [1, 0, 0, 0] },
				{ id: 'p2', name: 'B', embedding: [0, 1, 0, 0] }
			];
			expect(suggest(v1, profiles)?.id ?? null).toBe(
				suggest(v1, [...profiles].reverse())?.id ?? null
			);
			expect(recognise(v1, profiles)?.id ?? null).toBe(
				recognise(v1, [...profiles].reverse())?.id ?? null
			);
		},
		{ arbitrary: { seed: SEED + 13, runs: RUNS } }
	);

	it.prop(
		'extractCalendarEvent lowercases emails, excludes self/declined, and assembleResearch round-trips references',
		{
			name: AlphaWord,
			self: Schema.Boolean,
			declined: Schema.Boolean,
			sourceCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))
		},
		({ name, self, declined, sourceCount }) => {
			const extracted = extractCalendarEvent({
				etag: '"e1"',
				organizer: { email: `  ORG@${name}.TEST `, self },
				attendees: [
					{ email: `Guest@${name}.TEST`, responseStatus: declined ? 'declined' : 'accepted' },
					{ email: `guest@${name}.test`, responseStatus: 'accepted' }
				],
				extendedProperties: { private: { norbital_activity: 'act-id' } }
			});
			expect(extracted.organizer_email).toBe(self ? null : `org@${name}.test`);
			expect(extracted.attendee_emails).toEqual([`guest@${name}.test`]);
			for (const email of participantEmails(extracted)) {
				expect(email).toBe(email.toLowerCase());
			}

			const sources = Array.from({ length: sourceCount }, (_, i) => ({
				url: `https://${name}.test/doc-${i + 1}`,
				title: `Source ${i + 1}`
			}));
			const citations = sources.map((_, i) => `[${i + 1}]`).join(' ');
			const assembled = assembleResearch({
				findings: `Overview findings ${citations}.`,
				use_cases: [],
				sources
			});
			const parsed = parseResearch(assembled.research);
			expect(parsed.references).toHaveLength(sourceCount);
		},
		{ arbitrary: { seed: SEED + 14, runs: RUNS } }
	);
});
