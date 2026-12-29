import type { PlainDate } from '@norbital-ai/fuselage';
import {
	inForce,
	leafLength,
	opens,
	patchOf,
	type Change
} from '../../../../service/dated/+service.js';
import { LAW_DEPTH, LAW_ROWS } from '../../../../service/law_fold/+service.js';
import type { JsonObject } from '../../../../service/contracts/io.js';
import {
	isDynObject,
	isJsonObject,
	stableJson,
	type Json
} from '../../../../service/foundation/+service.js';

/** The law's own blocks as a finding's family; a change to one names no `row_code`. */
export const SETTINGS_FAMILY = 'jurisdiction';
/** A change's `field_path` when it adds or removes a whole catalogue row. */
export const WHOLE_ROW = '$row';
/** The blocks of a law that are not rows: a change with no `row_code` starts its path at one of them. */
export const SETTINGS_BLOCKS = [
	'conversions',
	'ledger',
	'lookup',
	'work_regions',
	'employee_statutory_parameters',
	'entity_statutory_parameters'
] as const;
const BLOCKS: readonly string[] = SETTINGS_BLOCKS;
/** A change never moves a row's code or its place in the chain. */
const PROTECTED = new Set(['code', 'previous']);
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);

/** Official statutory, judicial, central-bank and national-insurer hosts outside `.gov`/`.go` ccTLDs. */
const OFFICIAL_STATUTORY_HOSTS = new Set([
	// CN: Shanghai Housing Provident Fund Management Center
	'shzfgjj.cn',
	// ID: Constitutional Court of Indonesia (Mahkamah Konstitusi RI)
	'mkri.id',
	// JP: Japan Health Insurance Association (Kyokai Kenpo)
	'kyoukaikenpo.or.jp',
	// PH: Office of the National Administrative Register (ONAR, EO 292 Book VII ch.2 s.3)
	'naro.law.upd.edu.ph',
	// SG: Tripartite Alliance Limited & statutory Self-Help Group trustees
	'tal.sg',
	'cdac.org.sg',
	'sinda.org.sg',
	'mendaki.org.sg',
	'eurasians.sg',
	// TH: Bank of Thailand, PDPC, SEC (Provident Fund)
	'bot.or.th',
	'pdpc.or.th',
	'sec.or.th',
	// VN: Government Portal, National Database of Legal Documents (MOJ), National Assembly
	'chinhphu.vn',
	'vbpl.vn',
	'quochoi.vn'
]);

const matchesOfficialHost = (hostname: string): boolean => {
	const host = hostname.toLowerCase();
	if (/\.(gov|go)(\.[a-z]{2}|\.taipei)?$/.test(host)) return true;
	for (const allowed of OFFICIAL_STATUTORY_HOSTS)
		if (host === allowed || host.endsWith(`.${allowed}`)) return true;
	return false;
};

// A jurisdiction's registered sources may also include a host that HR reviewed manually.
// An active entry never permits plaintext, credentials in the URL or an unrelated government.
const JURISDICTIONS = new Set(['CN', 'ID', 'JP', 'MY', 'PH', 'SG', 'TH', 'TW', 'VN']);
export const officialSource = (
	url: string,
	jurisdiction?: string,
	active?: ReadonlySet<string>
): boolean => {
	const parsed = URL.parse(url);
	if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || parsed.port)
		return false;
	const host = parsed.hostname;
	if (!matchesOfficialHost(host)) return active?.has(host) === true;
	if (jurisdiction === undefined || !JURISDICTIONS.has(jurisdiction)) return true;
	return (
		host.endsWith('.' + jurisdiction.toLowerCase()) ||
		(jurisdiction === 'TW' && host.endsWith('.gov.taipei'))
	);
};
/** The host a source lives on, empty for what is not a URL; sources move page by page, rarely host by host. */
export const hostOf = (url: string): string => URL.parse(url)?.hostname ?? '';
/** A pinpoint after a citation (a section, article, regulation, paragraph or schedule of it): the instrument is the same without it. */
const PINPOINT =
	/[\s,;]+(?:s|ss|sec|secs|section|sections|reg|regs|regulation|regulations|para|paras|paragraph|paragraphs|art|arts|article|articles|sch|schedule|pasal|điều|มาตรา|§)\.?\s*\d{1,3}(?!\d).*$|第[\d一二三四五六七八九十百千]+条.*$/iu;
/** A citation as a stable key: the same instrument, however a run spells it or whichever part of it a run cites, is one finding. */
export const instrumentKey = (instrument: string): string =>
	instrument
		.replace(PINPOINT, '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '');

export const FAMILIES = [
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog',
	'allowance_catalog',
	'overtime_catalog',
	'statutory_contribution_catalog',
	'workplace_case_catalog',
	'work_event_catalog',
	'registered_rule',
	'registered_effect'
] as const;

/** The taxonomy a finding is classified against: what each family holds, as research reads it. */
export const FAMILY_NOTES: { readonly [family: string]: string } = {
	[SETTINGS_FAMILY]:
		'Jurisdiction-wide values and shapes: `lookup` constants, `conversions` and rounding, the ledger scope, work regions, the employee and entity statutory parameterss.',
	leave_catalog: 'Statutory and contractual leave entitlements.',
	claim_catalog: 'Reimbursable expense types.',
	adhoc_catalog: 'One-off pay and deduction items.',
	loan_catalog: 'Employee loan and advance types.',
	allowance_catalog: 'Recurring allowances and their statutory treatment.',
	overtime_catalog: 'Overtime and premium-pay rates.',
	statutory_contribution_catalog:
		'Contribution and tax schemes an employee or employer pays, each with rates and ceilings in `lookup`.',
	workplace_case_catalog: 'Workplace case types such as injury or disciplinary cases.',
	work_event_catalog: 'Dated work conditions such as heat, disaster, epidemic or suspension.',
	registered_rule:
		'Checks a record must pass, such as minimum wages, normal hours, minimum working ages and the wage period, each with its thresholds in `lookup`.',
	registered_effect:
		'Duties a record raises, such as contribution and tax remittance, filing and notice deadlines, each with its days and amounts in `lookup`.'
};

const known_family = (family: string): boolean => Object.hasOwn(FAMILY_NOTES, family);
/** Whether a family's agent is asked about a memo: one of its families, or none known, which the law's settings take. */
export const asksAbout = (family: string, families: readonly string[]): boolean =>
	families.some(known_family) ? families.includes(family) : family === SETTINGS_FAMILY;

/** A finding as a run reports it. */
export type ReportedFinding = {
	/** The memo it completes, by id. */
	readonly memo?: string | null | undefined;
	readonly instrument: string;
	readonly title: string;
	readonly fit: 'VALUE' | 'ROW' | 'STRUCTURAL';
	readonly families?: readonly string[] | null | undefined;
	readonly summary?: string | null | undefined;
	readonly announced_on?: string | null | undefined;
	readonly source_urls?: readonly string[] | null | undefined;
	readonly source_quote?: string | null | undefined;
	readonly notes?: string | null | undefined;
};
export type FindingStatus = 'PROPOSED' | 'CONFIRMED' | 'REJECTED';
export type KnownFinding = {
	readonly id: string;
	readonly instrument_key: string;
	readonly status: FindingStatus;
	/** What a memo lacks. */
	readonly missing: string | null;
	readonly families: readonly string[];
	readonly source_urls: readonly string[];
};
type FiledFinding = Omit<ReportedFinding, 'instrument' | 'memo' | 'announced_on'> & {
	readonly announced_on: PlainDate | null;
	readonly instrument_key: string;
	readonly families: readonly string[];
	readonly source_urls: readonly string[];
};
/** A text that says something: an answer, or a row, may hold an empty one. */
export const text = (value: string | null | undefined): string | null => value || null;
const isDate = (value: string | null | undefined): value is PlainDate =>
	value != null && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * What a discovery run's answer does to the ledger. An instrument already on file never opens a second row: a proposed
 * one gains the new sources, a memo becomes the finding that completes it, and one a person decided stays decided,
 * rejected included. Pure.
 */
export const sortFindings = (
	reported: readonly ReportedFinding[],
	known: readonly KnownFinding[]
) => {
	const fresh = new Map<string, FiledFinding>();
	const completed = new Map<string, FiledFinding>();
	const merged = new Map<string, readonly string[]>();
	const decided: string[] = [];
	for (const { instrument, memo, ...finding } of reported) {
		const instrument_key = instrumentKey(instrument);
		if (instrument_key === '') continue;
		const urls = finding.source_urls ?? [];
		const families = (finding.families ?? []).filter(known_family);
		const keyed = known.find((row) => row.instrument_key === instrument_key);
		const on_file =
			known.find((row) => row.id === memo) ??
			keyed ??
			known.find((row) => completed.get(row.id)?.instrument_key === instrument_key);
		/** The finding as filed: what an earlier answer or a memo already names of it comes with it. */
		const filed = (
			earlier: FiledFinding | undefined,
			held: { readonly families: readonly string[]; readonly source_urls: readonly string[] }
		): FiledFinding => {
			const all = [
				...new Set([
					...(earlier?.families ?? []),
					...families,
					...held.families.filter(known_family)
				])
			];
			return {
				...(earlier ?? finding),
				instrument_key,
				// what names no known family cannot be drafted as data: a person decides how to model it
				fit: all.length === 0 ? 'STRUCTURAL' : (earlier?.fit ?? finding.fit),
				families: all,
				announced_on: isDate(finding.announced_on) ? finding.announced_on : null,
				source_urls: [...new Set([...(earlier?.source_urls ?? []), ...urls, ...held.source_urls])]
			};
		};
		if (on_file === undefined) {
			fresh.set(
				instrument_key,
				filed(fresh.get(instrument_key), { families: [], source_urls: [] })
			);
		} else if (on_file.status === 'PROPOSED' && on_file.missing !== null) {
			const taken =
				(keyed !== undefined && keyed.id !== on_file.id) ||
				fresh.has(instrument_key) ||
				[...completed].some(
					([id, row]) => id !== on_file.id && row.instrument_key === instrument_key
				);
			completed.set(on_file.id, {
				...filed(completed.get(on_file.id), on_file),
				// an instrument that completes two memos names one of them: the other keeps its own key
				...(taken ? { instrument_key: on_file.instrument_key } : {})
			});
		} else if (on_file.status !== 'PROPOSED') decided.push(instrument_key);
		else {
			const added = urls.filter((url) => !on_file.source_urls.includes(url));
			if (added.length > 0) merged.set(on_file.id, [...on_file.source_urls, ...added]);
			decided.push(instrument_key);
		}
	}
	return { fresh: [...fresh.values()], completed: [...completed], merged: [...merged], decided };
};

/** The hosts a law's `references` cite and the ledger does not hold yet, as sources; only official ones start active. */
export const referenceSources = (
	rows: readonly JsonObject[],
	held: readonly string[],
	jurisdiction?: string
): readonly {
	readonly title: string;
	readonly url: string;
	readonly status: 'ACTIVE' | 'PROPOSED';
}[] => {
	const hosts = new Map<string, { title: string; url: string; status: 'ACTIVE' | 'PROPOSED' }>();
	for (const reference of rows.flatMap((row) =>
		Array.isArray(row.references) ? row.references : []
	)) {
		if (!isDynObject(reference) || typeof reference.url !== 'string') continue;
		const origin = URL.parse(reference.url)?.origin;
		// an archive mirrors hosts that refuse a reader: neither it nor they are a place research can read
		if (origin === undefined || hostOf(origin) === 'web.archive.org') continue;
		if (held.includes(origin) || hosts.has(origin)) continue;
		hosts.set(origin, {
			title: hostOf(origin),
			url: origin,
			status: officialSource(reference.url, jurisdiction) ? 'ACTIVE' : 'PROPOSED'
		});
	}
	return [...hosts.values()];
};

export type ReportedChange = {
	readonly row_code?: string | null | undefined;
	readonly field_path: string;
	readonly new_value?: Json | null | undefined;
	readonly effective_from?: string | null | undefined;
	readonly notes?: string | null | undefined;
};
/** A patch of a law from a date: what one `jurisdiction_change` row holds. */
export type DatedPatch = { readonly effective_from: string; readonly law: JsonObject };

const step = (value: Json | undefined, key: string): Json | undefined =>
	isJsonObject(value)
		? Object.hasOwn(value, key)
			? value[key]
			: undefined
		: Array.isArray(value) && /^\d+$/.test(key)
			? value[Number(key)]
			: undefined;
const at = (value: Json | undefined, path: readonly string[]): Json | undefined =>
	path.reduce(step, value);

/** `held` with the value at `path` under it replaced, or taken away when `value` is null; `undefined` on invalid array indexing. */
const replaced = (
	held: Json | undefined,
	path: readonly string[],
	value: Json
): Json | undefined => {
	const [key, ...rest] = path;
	if (key === undefined) return value;
	const last = rest.length === 0;
	if (Array.isArray(held)) {
		if (!/^\d+$/.test(key)) return undefined;
		const index = Number(key);
		if (!Number.isInteger(index) || index < 0) return undefined;
		const copy: Json[] = [...held];
		if (last && value === null) {
			if (index >= copy.length) return undefined;
			copy.splice(index, 1);
			return copy;
		}
		if (index > copy.length) return undefined;
		const next = replaced(copy[index], rest, value);
		if (next === undefined) return undefined;
		copy[index] = next;
		return copy;
	}
	const { [key]: old, ...others } = isJsonObject(held) ? held : {};
	if (last && value === null) return others;
	const next = replaced(old, rest, value);
	return next === undefined ? undefined : { ...others, [key]: next };
};
/** A patch with `value` at `path`; a null stays, because in a patch it takes the value away. */
const patched = (patch: JsonObject, path: readonly string[], value: Json): JsonObject => {
	const [key = '', ...rest] = path;
	const under = patch[key];
	return {
		...patch,
		[key]: rest.length === 0 ? value : patched(isJsonObject(under) ? under : {}, rest, value)
	};
};

/**
 * Turns what a run reported for one family into the finding's patches, one per effective date, deterministically. A
 * law is patched three keys deep (family, row code, field), so a deeper path carries its whole field with the one
 * value changed, read from the law as it stands on that date with the finding's earlier steps: a staged law chains.
 * A value the law already holds on its date, or a patch research already filed, is no change. A change the source
 * does not date is no patch: it is named in `undated` for a person to date. Pure.
 */
export const planChanges = ({
	family,
	chain,
	drafted,
	known,
	reported
}: {
	readonly family: string;
	/** The law's changes in force. */
	readonly chain: readonly Change[];
	/** The patches this finding already holds. */
	readonly drafted: readonly DatedPatch[];
	/** The patches research filed under other findings, whatever their state. */
	readonly known: readonly DatedPatch[];
	readonly reported: readonly ReportedChange[];
}) => {
	const first = chain.map((row) => row.effective_from).toSorted()[0];
	const patches = new Map(drafted.map((row) => [row.effective_from, row.law]));
	const written = new Set<string>();
	const proposed: string[] = [];
	const skipped: string[] = [];
	const undated: string[] = [];
	const dated = (change: ReportedChange) =>
		isDate(change.effective_from) ? change.effective_from : null;
	for (const change of [...reported].toSorted((left, right) =>
		(dated(left) ?? '').localeCompare(dated(right) ?? '')
	)) {
		const row_code = change.row_code == null || change.row_code === '' ? null : change.row_code;
		const whole = change.field_path === WHOLE_ROW;
		const parts = whole ? [] : change.field_path.split('.');
		const path = row_code === null ? parts : [family, row_code, ...parts];
		const label = `${row_code === null ? SETTINGS_FAMILY : family}/${row_code ?? 'settings'}/${change.field_path}`;
		const value = change.new_value ?? null;
		const date = dated(change);
		// undated law stays undated: the research date is never its effective date
		if (date === null) {
			undated.push(`${label}: ${stableJson(value)}${change.notes ? ` (${change.notes})` : ''}`);
			continue;
		}
		const state = inForce(
			[
				...chain,
				...[...patches].map(([effective_from, patch]) => ({
					id: `drafted/${effective_from}`,
					effective_from,
					patch
				}))
			],
			date,
			LAW_DEPTH
		).state;
		const current = at(state, path);
		const fits =
			// a patch runs forward from the law's first change, never before it
			first !== undefined &&
			date > first &&
			path.length >= 2 &&
			!path.some((part) => part === '' || UNSAFE.has(part)) &&
			(row_code === null
				? BLOCKS.includes(path[0] ?? '')
				: LAW_ROWS.some((rows) => rows === family) &&
					(whole
						? // a row is added or removed whole; the chain takes field changes only
							family !== 'subtotal' &&
							(value === null
								? current !== undefined
								: current === undefined && isJsonObject(value))
						: !PROTECTED.has(parts[0] ?? '') && at(state, [family, row_code]) !== undefined));
		if (!fits || (!whole && stableJson(current ?? null) === stableJson(value))) {
			skipped.push(label);
			continue;
		}
		const leaf = path.slice(0, leafLength(LAW_DEPTH, path));
		const set: Json | undefined =
			whole && isJsonObject(value)
				? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'code'))
				: path.length > leaf.length
					? replaced(at(state, leaf), path.slice(leaf.length), value)
					: // a value the fold reads key by key is stated as what changes in it, a key gone as `null`
						isJsonObject(value) && opens(LAW_DEPTH, leaf)
						? patchOf(isJsonObject(current) ? current : {}, value, LAW_DEPTH, leaf)
						: value;
		if (set === undefined) {
			skipped.push(label);
			continue;
		}
		if (
			known.some((other) => {
				const filed = at(other.law, leaf);
				return (
					other.effective_from === date &&
					filed !== undefined &&
					stableJson(filed) === stableJson(set)
				);
			})
		) {
			skipped.push(label);
			continue;
		}
		patches.set(date, patched(patches.get(date) ?? {}, leaf, set));
		written.add(date);
		proposed.push(`${label}@${date}`);
	}
	return {
		planned: [...patches].flatMap(([effective_from, law]): readonly DatedPatch[] =>
			written.has(effective_from) ? [{ effective_from, law }] : []
		),
		proposed,
		skipped,
		undated
	};
};
