<script lang="ts">
	/**
	 * What a person has left today: one line per leave and claim row in the window in force, read from the balance.
	 * Statutory and pay totals are amounts paid, not left: they sit in their own section. Earlier windows wait behind
	 * History. Read-only: HR adjusts a balance from the ledger.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table, Tabs, enum_text } from '@norbital-ai/ui';
	import { Result } from 'effect';
	import {
		accountsOf,
		eventsOf,
		leftIn
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import { personOf } from '../../../data/model/employee_profile/employee_balance/service/entry_postings.js';
	import {
		withheld,
		type Withheld
	} from '../../../data/model/employee_profile/employee_balance/service/service.js';
	import { employmentOn, startsOf } from '../../../data/model/employee_profile/service/person.js';
	import { getErrorMessage, isJsonObject, jsonObject, type JsonObject } from '../../foundation.js';
	import { objectValue } from '../../reads.js';
	import { pageLaws } from '../law.svelte.js';
	import type { PersonRead } from './person_read.svelte.js';

	let {
		ctx,
		account,
		read,
		profile
	}: { ctx: PageContext; account: unknown; read: PersonRead; profile: JsonObject } = $props();
	const t = ctx.t;
	const today = String(ctx.clock('day').today);

	const COUNTED = ['leave', 'claim'] as const;
	const PAID = ['statutory', 'pay'] as const;
	const WINDOWS = ['Y', 'M', 'S', 'B', 'L', 'E'] as const;
	/** `<scope>.<window letter>.<start>` in words: "Year from 2026-01-01". */
	const windowName = (period: string) => {
		const [, letter, start = ''] = /\.([YMSBLE])\.(\d{4}-\d{2}-\d{2})$/.exec(period) ?? [];
		const kind = WINDOWS.find((known) => known === letter);
		return kind === undefined
			? period
			: `${t(`balance.window.${kind}`)} ${kind === 'M' ? start.slice(0, 7) : start}`;
	};
	const accounts = $derived(accountsOf(account));
	// the rows' words and units, from today's law of the countries the balance holds
	const scopes = $derived([
		...new Set(
			Object.values(accounts).flatMap((codes) =>
				Object.values(codes).flatMap((periods) =>
					Object.keys(periods).map((period) => period.split('.')[0] ?? '')
				)
			)
		)
	]);
	/** The stint that covers today, and the law it answers to. */
	const stint = $derived(
		read.stints.find(
			(row) => row.effective_range.from <= today && (row.effective_range.to ?? today) >= today
		)
	);
	const scope = $derived(read.company(stint?.entity_id)?.settings_code);
	const laws = pageLaws(ctx, () => [...new Set([...scopes, ...(scope == null ? [] : [scope])])]);
	// ponytail: every window reads today's law; read the window's own day if a code's description or unit ever changes
	const known = $derived.by(() => {
		const about = new Map<string, string>();
		const hours = new Set<string>();
		const currency = new Map<string, string>();
		const described = (key: string, value: unknown) => {
			if (typeof value === 'string' && value !== '') about.set(key, value);
		};
		for (const scope of scopes) {
			const law = laws.on(scope, today);
			if (law === undefined) continue;
			currency.set(scope, String(law.settings.currency));
			for (const row of law.rows.leave_catalog) {
				described(`leave/${String(row.code)}`, row.description);
				if (isJsonObject(row.lookup) && row.lookup.unit === 'HOUR') hours.add(String(row.code));
			}
			for (const row of law.rows.claim_catalog)
				described(`claim/${String(row.code)}`, row.description);
			for (const row of law.rows.statutory_contribution_catalog)
				described(`statutory/${String(row.code).split('.')[0]}`, row.description);
			for (const row of law.rows.subtotal) described(`pay/${String(row.code)}`, row.name);
		}
		return { about, hours, currency };
	});
	const unitOf = (family: string, code: string, period: string) =>
		family === 'claim'
			? (known.currency.get(period.split('.')[0] ?? '') ?? t('balance.unit.MONEY'))
			: t(known.hours.has(code) ? 'balance.unit.HOUR' : 'balance.unit.DAY');
	/** Each code's windows, the one in force today first: the newest that has started. */
	const windows = (families: readonly string[]) =>
		families.flatMap((family) =>
			Object.entries(accounts[family] ?? {}).flatMap(([code, periods]) => {
				const started = Object.keys(periods)
					.filter((period) => period.slice(-10) <= today)
					.toSorted((one, other) => other.slice(-10).localeCompare(one.slice(-10)));
				return started.map((period, index) => ({
					id: `${family}/${code}/${period}`,
					family,
					code,
					period,
					current: index === 0,
					measures: periods[period] ?? {}
				}));
			})
		);
	const counted = $derived(
		windows(COUNTED)
			.map(({ measures, ...line }) => ({
				...line,
				item: line.code,
				about: known.about.get(`${line.family}/${line.code}`) ?? '',
				window: windowName(line.period),
				entitled: measures.entitled ?? measures.limit ?? 0,
				carried: line.family === 'leave' ? (measures.carried ?? 0) : null,
				used: measures.used ?? 0,
				left: leftIn(measures),
				unit: unitOf(line.family, line.code, line.period)
			}))
			.toSorted(
				(one, other) =>
					one.family.localeCompare(other.family) ||
					one.code.localeCompare(other.code) ||
					other.period.slice(-10).localeCompare(one.period.slice(-10))
			)
	);
	const paid = $derived(
		windows(PAID)
			.filter((line) => line.current)
			.map(({ measures, ...line }) => ({
				...line,
				item:
					line.family === 'pay' ? (known.about.get(`pay/${line.code}`) ?? line.code) : line.code,
				about: known.about.get(`statutory/${line.code.split('.')[0]}`) ?? '',
				window: windowName(line.period),
				paid: measures.paid ?? measures.total ?? 0
			}))
			.toSorted(
				(one, other) =>
					// statutory before pay totals
					other.family.localeCompare(one.family) || one.item.localeCompare(other.item)
			)
	);
	const reasonOf = (why: Withheld): string => {
		switch (why._tag) {
			case 'Fact':
				return why.fact === 'engagement'
					? t(why.needs === 'FULL_TIME' ? 'balance.why.full_time' : 'balance.why.engagement')
					: why.fact === 'employer'
						? t('balance.why.employer')
						: why.recorded
							? t('balance.why.for', { value: enum_text(why.needs).toLowerCase() })
							: t(
									why.fact === 'gender'
										? 'balance.why.gender_missing'
										: 'balance.why.marital_status_missing'
								);
			case 'Event': {
				const kinds = why.kinds
					.filter((kind) => kind !== 'CHILD_BIRTH')
					.map((kind) => enum_text(kind))
					.join(', ');
				return kinds === ''
					? t('balance.why.child')
					: t(
							why.kinds.includes('CHILD_BIRTH')
								? 'balance.why.child_or_event'
								: 'balance.why.event',
							{ kinds }
						);
			}
			case 'Lapsed':
				return t('balance.why.lapsed', { date: why.after });
			case 'Service':
				return t('balance.why.service', { date: why.from });
			case 'Adjustment':
				return t('balance.why.adjustment');
			case 'Rule':
				return t('balance.why.rule');
		}
	};
	/** The leave of today's law this person gets nothing from, each with what would change it. */
	const none = $derived.by(() => {
		const law = laws.on(scope, today);
		if (stint === undefined || law === undefined) return [];
		const parts = {
			stint: jsonObject(stint),
			terms: stint.terms.map(jsonObject),
			parameters: stint.parameters.map(jsonObject),
			profile,
			dependants: read.dependants.map(jsonObject)
		};
		const contract = employmentOn(parts, today);
		const starts = startsOf(
			parts.stint,
			read.stints.map(jsonObject),
			new Map(read.companies.map((row) => [row.id, row.settings_code])),
			profile.cumulative_service === true
		);
		const company = read.company(stint.entity_id);
		const person = personOf(
			contract,
			starts,
			company === undefined ? undefined : jsonObject(company)
		);
		const subject = {
			scope: law.code,
			started: starts.service_started_on,
			events: eventsOf(contract)
		};
		return law.rows.leave_catalog.flatMap((row) => {
			const code = String(row.code);
			const why = Result.try({
				try: () =>
					withheld(objectValue(row.lookup), person, subject, today, (day) => {
						const then = laws.on(scope, day)?.rows.leave_catalog.find((item) => item.code === code);
						return then === undefined ? undefined : objectValue(then.lookup);
					}),
				catch: getErrorMessage
			});
			const reason = Result.isFailure(why)
				? t('balance.why.failed', { message: why.failure })
				: why.success === undefined
					? undefined
					: reasonOf(why.success);
			return reason === undefined
				? []
				: [
						{
							id: code,
							item: code,
							about: typeof row.description === 'string' ? row.description : '',
							reason
						}
					];
		});
	});
	const number = { kind: 'number' } as const;
</script>

{#snippet itemCell({ row }: { row: { item: string; about: string } })}<span
		class="block truncate"
		title={row.about === '' ? undefined : row.about}
	>
		{row.item}
	</span>{/snippet}

{#snippet reasonCell({ row }: { row: { reason: string } })}<span class="block whitespace-normal">
		{row.reason}
	</span>{/snippet}

{#snippet currentBalances()}
	<Table
		{ctx}
		of={counted.filter((line) => line.current)}
		key="person-balance-left"
		toolbar={{
			new: false,
			title: t('balance.overview'),
			description: t('balance.overview_help')
		}}
		columns={[
			{ field: 'item', label: t('balance.item'), cell: itemCell },
			{ field: 'window', label: t('balance.window') },
			{ field: 'entitled', label: t('balance.entitled'), kind: number, align: 'end' },
			{ field: 'carried', label: t('balance.carried'), kind: number, align: 'end' },
			{ field: 'used', label: t('balance.used'), kind: number, align: 'end' },
			{ field: 'left', label: t('balance.left'), kind: number, align: 'end' },
			{ field: 'unit', label: t('balance.unit') }
		]}
	/>
{/snippet}
{#snippet historyBalances()}
	<Table
		{ctx}
		of={counted.filter((line) => !line.current)}
		key="person-balance-history"
		toolbar={{ new: false, title: t('balance.history') }}
		columns={[
			{ field: 'item', label: t('balance.item'), cell: itemCell },
			{ field: 'window', label: t('balance.window') },
			{ field: 'entitled', label: t('balance.entitled'), kind: number, align: 'end' },
			{ field: 'carried', label: t('balance.carried'), kind: number, align: 'end' },
			{ field: 'used', label: t('balance.used'), kind: number, align: 'end' },
			{ field: 'left', label: t('balance.left'), kind: number, align: 'end' },
			{ field: 'unit', label: t('balance.unit') }
		]}
	/>
{/snippet}
{#snippet paidBalances()}
	<Table
		{ctx}
		of={paid}
		key="person-balance-paid"
		toolbar={{ new: false, title: t('balance.paid'), description: t('balance.paid_help') }}
		columns={[
			{ field: 'item', label: t('balance.item'), cell: itemCell },
			{ field: 'window', label: t('balance.window') },
			{ field: 'paid', label: t('balance.paid_amount'), kind: number, align: 'end' }
		]}
	/>
{/snippet}

{#snippet noneBalances()}
	<Table
		{ctx}
		of={none}
		key="person-balance-none"
		toolbar={{ new: false, title: t('balance.none'), description: t('balance.none_help') }}
		columns={[
			{ field: 'item', label: t('balance.item'), cell: itemCell },
			{ field: 'reason', label: t('balance.why'), cell: reasonCell }
		]}
	/>
{/snippet}

<Tabs
	tabs={[
		{ name: 'overview', title: t('balance.overview'), body: currentBalances },
		...(none.length > 0 ? [{ name: 'none', title: t('balance.none'), body: noneBalances }] : []),
		...(paid.length > 0 ? [{ name: 'paid', title: t('balance.paid'), body: paidBalances }] : []),
		{ name: 'history', title: t('balance.history'), body: historyBalances }
	]}
/>
