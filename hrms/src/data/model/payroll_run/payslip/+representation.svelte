<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Exit, Schema } from 'effect';
	import { enum_text, format, Icon, RecordShell, Tooltip } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		emptyPayslipBreakdown,
		PayslipBreakdown,
		RECOVERY
	} from '../service/payslip_breakdown.js';
	import { moneyKind } from '../../../../lib/ui/format/money_kind.js';

	type Line = PayslipBreakdown['lines'][number];

	const signedValue = (line: Line) => (line.direction === 'DEDUCT' ? -line.amount : line.amount);

	let { view, ctx }: { view: ModelRecordView<'payslip'>; ctx: ModelPageContext<'payslip'> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const breakdownState = $derived.by(() => {
		if (record === null) return { ok: true as const, value: emptyPayslipBreakdown };
		const exit = Schema.decodeUnknownExit(PayslipBreakdown)(record.breakdown);
		return Exit.isSuccess(exit) ? { ok: true as const, value: exit.value } : { ok: false as const };
	});
	const breakdown = $derived(breakdownState.ok ? breakdownState.value : emptyPayslipBreakdown);

	// A payslip is its saved breakdown. The period's own lines stand under the subtotal each names, in the order of the
	// saved checkpoints, each group closed by the value saved for its checkpoint: the first opens with base pay and the
	// last is net pay, which closes the payslip. A line that names none of them (what could not be taken back from a
	// month that paid nothing) comes last. Lines a run carried from another period stand apart.
	const carried = (line: Line) => line.period !== undefined || line.back_pay_period !== undefined;
	const employee = $derived(breakdown.lines.filter((line) => line.party === 'EMPLOYEE'));
	const groups = $derived.by(() => {
		const { checkpoints } = breakdown;
		const places = new Map(checkpoints.map((point, index) => [point.code, index]));
		return [
			...Map.groupBy(
				employee.filter((line) => !carried(line)),
				(line) => places.get(line.subtotal) ?? checkpoints.length
			)
		]
			.toSorted(([one], [other]) => one - other)
			.map(([place, lines]) => ({
				lines,
				closing: place > 0 && place < checkpoints.length - 1 ? checkpoints[place] : undefined
			}));
	});
	const adjustments = $derived(employee.filter(carried));
	const employer = $derived(breakdown.lines.filter((line) => line.party === 'EMPLOYER'));

	// the payslip's run, and the currency its company's law pays in
	const owner = $derived(
		record === null
			? null
			: ctx.query.payslip({
					name: 'paid',
					where: { id: { eq: record.id } },
					omit: ['gross_earnings', 'net_pay', 'breakdown'],
					limit: 1
				})
	);
	const slip = $derived(owner?.current?.rows[0]);
	const law = $derived(slip?.payroll_run_id?.entity_id?.settings_code);
	const paidIn = $derived.by(() => {
		if (law === undefined) return null;
		// fuselage-check:allow page-read-waterfall -- the currency is that of the law the payslip's company names
		return ctx.query.jurisdiction({
			name: 'default',
			where: { code: { eq: law } },
			limit: 1
		});
	});
	const currency = $derived(paidIn?.current?.rows[0]?.currency);
	const scale = $derived(moneyKind(currency).scale);
	/** Whether an exit settled this leave row by paying days out, or by taking days back: one payslip may hold both. */
	const settled = (code: string, sign: 1 | -1) =>
		(breakdown.cash_out ?? []).some((item) => item.code === code && item.amount * sign > 0);

	const contextLine = $derived.by(() => {
		const run = slip?.payroll_run_id;
		if (run == null) return '';
		const parts: string[] = [];
		const coverage = format({ kind: 'period', of: 'date' }, run.salary_coverage, {
			locale: ctx.locale
		});
		if (coverage !== '') parts.push(coverage);
		const payDate = format({ kind: 'date' }, run.pay_date, { locale: ctx.locale });
		if (payDate !== '') parts.push(ctx.t('app.payroll.pay_date', { date: payDate }));
		if (run.kind === 'OFF_CYCLE') parts.push(ctx.t('app.payroll.off_cycle'));
		return parts.join(' · ');
	});

	const cleanDecimal = (value: Parameters<typeof format>[1]) => {
		const numeric =
			typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
		return Number.isFinite(numeric)
			? (Math.abs(numeric) < 1e-12 ? 0 : numeric).toFixed(scale)
			: value;
	};
	/** Plain right-aligned statement figure (currency sits in the header and bottom line). */
	const figure = (value: Parameters<typeof format>[1]) =>
		format({ kind: 'money' }, cleanDecimal(value), { locale: ctx.locale });
	/** Accounting parentheses for deductions and contra-earnings. */
	const negative = (value: number) => `(${figure(Math.abs(value))})`;
	const signedFigure = (value: number) => (value < -1e-12 ? negative(value) : figure(value));
	const totalMoney = (value: Parameters<typeof format>[1]) =>
		format(
			{ kind: 'money' },
			cleanDecimal(value),
			currency === undefined ? { locale: ctx.locale } : { locale: ctx.locale, currency }
		);

	const lineLabel = (line: Line): string => {
		if (line.code === 'PRORATED' && line.source === 'employment')
			return ctx.t('app.payroll.line.proration');
		if (line.code === RECOVERY) return ctx.t('app.payroll.line.recovery_carried');
		if (line.source === 'leave_catalog_entry' && line.code === 'NPL')
			return ctx.t('app.payroll.line.npl');
		if (line.source === 'roster_entry' && line.code === 'UNDERTIME')
			return ctx.t('app.payroll.line.undertime');
		if (line.source === 'statutory_contribution_catalog')
			return line.code.replace(/_EMPLOYER$/, '');
		if (line.label !== '' && line.label !== line.code) return line.label;
		if (/^[A-Z0-9]{1,4}$/.test(line.code)) return line.code;
		return enum_text(line.code);
	};

	const lineHint = (line: Line): string | undefined => {
		if (line.code === 'PRORATED' && line.source === 'employment')
			return ctx.t('app.payroll.line.proration_hint');
		if (line.code === RECOVERY) return ctx.t('app.payroll.line.recovery_carried_hint');
		if (line.source === 'roster_entry' && line.code === 'UNDERTIME')
			return ctx.t('app.payroll.line.undertime_hint');
		return undefined;
	};

	const quantities = $derived(new Intl.NumberFormat(ctx.locale, { maximumFractionDigits: 4 }));
	const measure = (line: Line) => {
		if (line.quantity === undefined || line.unit === undefined || line.unit === 'MONEY') return '';
		const count = quantities.format(line.quantity);
		if (line.unit === 'DAY')
			return ctx.t(
				line.quantity === 1 ? 'app.payroll.unit.day_one' : 'app.payroll.unit.day_other',
				{
					count
				}
			);
		if (line.unit === 'HOUR')
			return ctx.t(
				line.quantity === 1 ? 'app.payroll.unit.hour_one' : 'app.payroll.unit.hour_other',
				{ count }
			);
		return `${count} ${line.unit.toLowerCase()}`;
	};

	const lineContext = (line: Line): string => {
		if (line.period !== undefined || line.back_pay_period !== undefined) return '';
		if (line.source === 'leave_catalog_entry') {
			if (line.direction === 'ADD')
				return settled(line.code, 1)
					? ctx.t('app.payroll.line.exit_encashment')
					: ctx.t('app.payroll.line.leave_encashment');
			if (settled(line.code, -1)) return ctx.t('app.payroll.line.overtaken_leave');
		}
		if (line.source === 'statutory_contribution_catalog' && line.party === 'EMPLOYEE')
			if (line.direction === 'ADD') return ctx.t('app.payroll.line.refund');
		return '';
	};

	const lineNote = (line: Line) =>
		[
			measure(line),
			lineContext(line),
			line.period,
			line.back_pay_period === undefined
				? ''
				: ctx.t('app.payroll.line.back_pay_for', { period: line.back_pay_period })
		]
			.filter(Boolean)
			.join(' · ');
</script>

{#snippet row(
	label: string,
	hint: string | undefined,
	value: string,
	options: {
		note?: string;
		muted?: boolean;
		subtotal?: boolean;
	} = {}
)}
	<Inline
		as="li"
		justify="between"
		align="start"
		gap="md"
		class={['text-sm', options.subtotal ? 'border-t py-2 font-medium' : 'py-1.5'].join(' ')}
	>
		<Stack gap="none" size="fill" class="min-w-0">
			<Inline gap="xs" align="start" class="min-w-0">
				<span
					class={[
						'min-w-0 flex-1 [overflow-wrap:anywhere]',
						options.muted && !options.subtotal ? 'text-muted-foreground' : ''
					]
						.filter(Boolean)
						.join(' ')}
				>
					{label}
				</span>
				{#if hint !== undefined}<Tooltip text={hint}>
						{#snippet trigger({ props })}
							<button
								{...props}
								type="button"
								aria-label={hint}
								class="relative top-0.5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
							>
								<Icon name="lucide:info" class="size-3.5" />
							</button>
						{/snippet}
					</Tooltip>{/if}
			</Inline>
			{#if options.note}<span class="text-xs text-muted-foreground">{options.note}</span>{/if}
		</Stack>
		<span
			class={[
				'shrink-0 tabular-nums',
				options.muted && !options.subtotal ? 'text-muted-foreground' : ''
			]
				.filter(Boolean)
				.join(' ')}
		>
			{value}
		</span>
	</Inline>
{/snippet}

{#snippet heading(title: string)}
	<h3 class="border-b pb-1.5 text-overline">
		{title}
	</h3>
{/snippet}

{#snippet lineRow(line: Line)}
	{@render row(lineLabel(line), lineHint(line), signedFigure(signedValue(line)), {
		note: lineNote(line),
		muted: line.direction === 'DEDUCT'
	})}
{/snippet}

{#snippet section(
	title: string,
	lines: readonly Line[],
	more: { help?: string; total?: readonly [label: string, value: string] }
)}
	{#if lines.length > 0}
		<Stack as="section" gap={more.help === undefined ? 'none' : 'xs'}>
			{@render heading(title)}
			{#if more.help !== undefined}<p class="text-xs text-muted-foreground">{more.help}</p>{/if}
			<Stack as="ul" gap="none">
				{#each lines as line}
					{@render lineRow(line)}
				{/each}
				{#if more.total !== undefined}
					{@render row(more.total[0], undefined, more.total[1], { subtotal: true })}
				{/if}
			</Stack>
		</Stack>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="payslip"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	{#if record !== null && !breakdownState.ok}
		<p role="alert" class="text-sm text-destructive">{ctx.t('component.error')}</p>
	{:else if record !== null}
		<Stack gap="lg">
			{#if contextLine !== '' || currency !== undefined}
				<Inline justify="between" align="start" gap="md" class="text-xs text-muted-foreground">
					<span class="min-w-0 flex-1 break-words">{contextLine}</span>
					{#if currency !== undefined}
						<span class="shrink-0 text-overline">{currency}</span>
					{/if}
				</Inline>
			{/if}

			{#if groups.length > 0}
				<Stack as="ul" gap="none">
					{#each groups as group}
						{#each group.lines as line}
							{@render lineRow(line)}
						{/each}
						{#if group.closing !== undefined}
							{@render row(group.closing.name, undefined, signedFigure(group.closing.value), {
								subtotal: true
							})}
						{/if}
					{/each}
				</Stack>
			{/if}

			{@render section(ctx.t('app.payroll.adjustments_for_earlier_periods'), adjustments, {
				help: ctx.t('app.payroll.adjustments_help')
			})}

			{#if Number(record.total_deductions) > 0}
				<Stack as="ul" gap="none">
					{@render row(ctx.t('app.payroll.gross_pay'), undefined, figure(record.gross_earnings))}
					{@render row(
						ctx.t('app.payroll.total_deductions'),
						undefined,
						negative(Number(record.total_deductions))
					)}
				</Stack>
			{/if}

			<Inline
				justify="between"
				align="center"
				gap="md"
				class="border-t border-b-2 border-foreground/30 py-3 text-base font-medium"
			>
				<span>{ctx.t('app.payroll.net_pay')}</span>
				<span class="shrink-0 tabular-nums">{totalMoney(record.net_pay)}</span>
			</Inline>

			{@render section(ctx.t('app.payroll.employer_contributions'), employer, {
				total: [ctx.t('app.payroll.total_employer_contributions'), figure(record.employer_cost)]
			})}
		</Stack>
	{/if}
</RecordShell>
