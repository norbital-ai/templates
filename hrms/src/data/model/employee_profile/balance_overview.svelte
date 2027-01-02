<script lang="ts">
	/**
	 * What a person has left today: one line per leave and claim row in the window in force, read from the balance.
	 * What their closed payslips paid this tax year is not left: it sits in its own section. Earlier windows wait behind
	 * History. Read-only: HR adjusts a balance from the ledger.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Icon, Table, Tabs, Tooltip, enum_text } from '@norbital-ai/ui';
	import { Inline } from '@norbital-ai/ui/layout';
	import { Result } from 'effect';
	import { accountsOf, periodKey, seenIn } from './employee_balance/service/core.js';
	import { linesOf } from '../payroll_run/service/payslip_breakdown.js';
	import { PlainDate } from '@norbital-ai/fuselage';
	import { standingIn, withheld, type Withheld } from './employee_balance/service/posting_plans.js';
	import { employmentOn, startsOf } from './service/person.js';
	import {
		getErrorMessage,
		isJsonObject,
		jsonObject,
		objectValue,
		type JsonObject
	} from '../../../service/foundation/+service.js';
	import { idOf } from '../../../service/reads/io.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';
	import type { PersonRead } from '../../../lib/ui/person/person_read.svelte.js';

	let {
		ctx,
		account,
		read,
		profile
	}: {
		ctx: PageContext<
			'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
		>;
		account: unknown;
		read: PersonRead;
		profile: JsonObject;
	} = $props();
	const t = ctx.t;
	const today = String(ctx.clock('day').today);

	const COUNTED = ['leave', 'claim'] as const;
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
				described(`statutory/${String(row.code)}`, row.description);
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
				item: enum_text(line.code),
				about: known.about.get(`${line.family}/${line.code}`) ?? '',
				window: windowName(line.period),
				entitled: measures.entitled ?? measures.limit ?? 0,
				carried: line.family === 'leave' ? (measures.carried ?? 0) : null,
				...seenIn(line.family, measures),
				unit: unitOf(line.family, line.code, line.period)
			}))
			.toSorted(
				(one, other) =>
					one.family.localeCompare(other.family) ||
					one.code.localeCompare(other.code) ||
					other.period.slice(-10).localeCompare(one.period.slice(-10))
			)
	);
	/** The tax year today falls in, under the law of the company they work for now. */
	const year = $derived.by(() => {
		const law = laws.on(scope, today);
		return law === undefined
			? undefined
			: periodKey(
					String(scope),
					{ kind: 'YEAR', start_month: Number(law.settings.tax_year_start_month ?? 1) },
					today,
					today
				);
	});
	const slips = $derived(
		year === undefined
			? null
			: ctx.query.payslip({
					name: 'paid',
					where: {
						employee_id: { eq: idOf('employee_profile', profile.id) },
						payroll_run_id: {
							is: {
								entity_id: { is: { settings_code: { eq: scope } } },
								state: { eq: 'CLOSED' },
								pay_date: { gte: PlainDate.unsafe(year.slice(-10)) }
							}
						}
					},
					omit: ['payroll_run_id'],
					// fuselage-check:allow page-read-limit -- one person's payslips of one year: what was paid is the sum of their lines
					limit: 1000,
					as_of: 'approved'
				})
	);
	const paid = $derived.by(() => {
		const rows = slips?.current?.rows ?? [];
		if (year === undefined || rows.length === 0) return [];
		const schemes = new Map<string, number>();
		for (const line of rows.flatMap(({ breakdown }) => linesOf(breakdown))) {
			if (line.source !== 'statutory_contribution_catalog') continue;
			// a refund comes off what was paid
			const paid = (line.direction === 'DEDUCT') === (line.party === 'EMPLOYEE') ? 1 : -1;
			const code = String(line.code);
			schemes.set(code, (schemes.get(code) ?? 0) + paid * Number(line.amount));
		}
		const total = (of: 'gross_earnings' | 'net_pay') =>
			rows.reduce((sum, row) => sum + Number(row[of] ?? 0), 0);
		const line = (item: string, paid: number, about = '') => ({
			id: item,
			item,
			about,
			window: windowName(year),
			paid
		});
		return [
			line(t('app.payroll.gross_pay'), total('gross_earnings')),
			...[...schemes]
				.toSorted(([one], [other]) => one.localeCompare(other))
				.map(([code, amount]) =>
					line(code, amount, known.about.get(`statutory/${code.replace(/_EMPLOYER$/, '')}`))
				),
			line(t('app.payroll.net_pay'), total('net_pay'))
		];
	});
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
			contract,
			read.stints.map(jsonObject),
			new Map(read.companies.map((row) => [row.id, row.settings_code]))
		);
		const company = read.company(stint.entity_id);
		const { person, subject } = standingIn(
			law.code,
			contract,
			starts,
			company === undefined ? undefined : jsonObject(company)
		);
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
							item: enum_text(code),
							about: typeof row.description === 'string' ? row.description : '',
							reason
						}
					];
		});
	});
	const number = { kind: 'number' } as const;
</script>

{#snippet itemCell({ row }: { row: { item: string; about: string } })}
	<Inline as="span" gap="xs" align="center" class="min-w-0">
		<span class="min-w-0 truncate">{row.item}</span>
		{#if row.about !== ''}
			<Tooltip text={row.about}>
				{#snippet trigger({ props })}
					<button
						{...props}
						type="button"
						aria-label={row.about}
						class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
						onclick={(event) => {
							event.stopPropagation();
							const handler = props.onclick as ((e: MouseEvent) => void) | undefined;
							handler?.(event);
						}}
					>
						<Icon name="lucide:info" class="size-3.5" />
					</button>
				{/snippet}
			</Tooltip>
		{/if}
	</Inline>
{/snippet}

{#snippet reasonCell({ row }: { row: { reason: string } })}<span class="block whitespace-normal">
		{row.reason}
	</span>{/snippet}

{#snippet windowsTable(lines: typeof counted, key: string, title: string, description?: string)}
	<Table
		{ctx}
		of={lines}
		{key}
		toolbar={{ new: false, title, ...(description === undefined ? {} : { description }) }}
		columns={[
			{ field: 'item', label: t('balance.item'), cell: itemCell },
			{ field: 'window', label: t('balance.window') },
			{
				field: 'entitled',
				label: t('balance.entitled'),
				card_label: t('balance.entitled'),
				kind: number,
				align: 'end'
			},
			{
				field: 'carried',
				label: t('balance.carried'),
				card_label: t('balance.carried'),
				kind: number,
				align: 'end'
			},
			{
				field: 'used',
				label: t('balance.used'),
				card_label: t('balance.used'),
				kind: number,
				align: 'end'
			},
			{
				field: 'left',
				label: t('balance.left'),
				card_label: t('balance.left'),
				kind: number,
				align: 'end'
			},
			{ field: 'unit', label: t('balance.unit') }
		]}
	/>
{/snippet}
{#snippet currentBalances()}
	{@render windowsTable(
		counted.filter((line) => line.current),
		'person-balance-left',
		t('balance.overview'),
		t('balance.overview_help')
	)}
{/snippet}
{#snippet historyBalances()}
	{@render windowsTable(
		counted.filter((line) => !line.current),
		'person-balance-history',
		t('balance.history')
	)}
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
