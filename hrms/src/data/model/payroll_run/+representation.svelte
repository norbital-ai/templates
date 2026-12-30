<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Stack } from '@norbital-ai/ui/layout';
	import { Alert, Form, RecordShell, Table, type RecordAction } from '@norbital-ai/ui';
	import { moneyKind } from '../../../lib/ui/format/money_kind.js';
	import { exportRunOvertimeReport } from './service/exports/overtime_report_download.js';
	import { exportSalaryListing } from './service/exports/salary_listing_download.js';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'payroll_run'>; ctx: ModelPageContext<'payroll_run'> } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const hrCtx = $derived(ctx.for('manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'));
	const updateCtx = $derived(ctx.with({ update: { payroll_run: ['state'] } }));
	/** Whom an off-cycle run names is seen on its payslips. */
	const FIELDS = [
		'state',
		'run_number',
		'period',
		'kind',
		'salary_coverage',
		'pay_date',
		'entity_id',
		'pay_group_id'
	] as const;
	/** What HR does with a run: a draft is closed, and the last one closed may be reopened. */
	const MOVES = {
		CLOSED: {
			label: 'app.payroll.close',
			confirm: 'app.payroll.confirm_close',
			request: 'app.payroll.request_close',
			confirm_request: 'app.payroll.confirm_request',
			effect: 'app.payroll.close_effect'
		},
		PREPARING: {
			label: 'app.payroll.reopen',
			confirm: 'app.payroll.confirm_reopen',
			request: 'app.payroll.request_reopen',
			confirm_request: 'app.payroll.confirm_request_reopen',
			effect: 'app.payroll.reopen_effect'
		}
	} as const;
	// months are reopened from the last one closed
	const later = $derived(
		record?.state === 'CLOSED' && record.kind === 'ON_CYCLE'
			? ctx.query.payroll_run({
					name: 'row',
					where: {
						pay_group_id: { eq: record.pay_group_id },
						kind: { eq: 'ON_CYCLE' },
						state: { eq: 'CLOSED' },
						period: { gt: record.period }
					},
					limit: 1
				})
			: null
	);
	const last = $derived(later === null || later.current?.rows.length === 0);
	/** The move the viewer may make, directly or through its approval. */
	const move = $derived.by(() => {
		if (view.mode === 'create') return null;
		const to: keyof typeof MOVES | null =
			record?.state === 'DRAFT'
				? 'CLOSED'
				: record?.state === 'CLOSED' && last
					? 'PREPARING'
					: null;
		if (to === null) return null;
		const direct = view.capabilities?.moves['state']?.includes(to) === true;
		return direct || view.capabilities?.proposal_moves['state']?.includes(to)
			? { to, direct, label: ctx.t(MOVES[to][direct ? 'label' : 'request']) }
			: null;
	});
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (record === null || move === null || updateCtx === null) return [];
		const target = { id: record.id, revision: record.revision };
		const { to, direct, label } = move;
		const updater = updateCtx;
		return [
			{
				key: to === 'CLOSED' ? 'close-run' : 'reopen-run',
				icon: to === 'CLOSED' ? 'lucide:lock' : 'lucide:rotate-ccw',
				label,
				confirm: {
					title: ctx.t(MOVES[to][direct ? 'confirm' : 'confirm_request'], {
						number: record.run_number,
						period: record.period
					}),
					body: ctx.t(MOVES[to].effect),
					confirm_label: label
				},
				run: () => {
					if (move?.to !== to || record?.id !== target.id) return;
					return updater.update.payroll_run([{ target, set: { state: to } }]);
				}
			}
		];
	});
	// where its calculation stands: being worked out, or why it cannot be. A revision from before runs said so holds none
	const calculation = $derived(record?.calculation);
	// the run's company pays in its law's currency
	const company = $derived(
		record === null
			? null
			: ctx.query.entity({
					name: 'row',
					where: { id: { eq: record.entity_id } },
					limit: 1
				})
	);
	const settingsCode = $derived(company?.current?.rows[0]?.settings_code ?? null);
	const paidIn = $derived.by(() => {
		if (settingsCode === null) return null;
		// fuselage-check:allow page-read-waterfall -- the currency is that of the law the run's company names
		return ctx.query.jurisdiction({
			name: 'default',
			where: { code: { eq: settingsCode } },
			limit: 1
		});
	});
	const MONEY = $derived(moneyKind(paidIn?.current?.rows[0]?.currency));
</script>

<RecordShell
	{ctx}
	of="payroll_run"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
	record_actions={recordActions}
>
	{#if record === null}
		<Form {ctx} of="payroll_run" mode="create" values={view.mode === 'create' ? view.values : {}} />
	{:else}
		<Stack size="fill" gap="lg">
			<!-- a reopening that waits for its approval is stored so too: nothing is worked out until it is decided -->
			{#if record.state === 'PREPARING' && record.$approval == null}
				<Alert.Root
					variant={calculation?.kind === 'stuck' ? 'warning' : 'info'}
					size="sm"
					role="status"
				>
					<Alert.Description>
						{calculation?.kind !== 'stuck'
							? ctx.t('app.payroll.preparing')
							: calculation.reason == null
								? ctx.t('app.payroll.failed')
								: ctx.t('app.payroll.stuck', { reason: calculation.reason })}
					</Alert.Description>
				</Alert.Root>
			{/if}
			<Form
				{ctx}
				of="payroll_run"
				mode="update"
				id={record.id}
				{record}
				fields={FIELDS}
				size="content"
			/>
			<Table
				{ctx}
				of="payslip"
				key="run-payslips"
				where={{ payroll_run_id: { eq: record.id } }}
				toolbar={{
					new: false,
					delete: false,
					title: ctx.t('v2.payslips'),
					actions:
						hrCtx !== null
							? [
									{
										icon: 'lucide:file-spreadsheet',
										name: ctx.t('app.payroll.export_listing'),
										run: () => exportSalaryListing(hrCtx, [record.id])
									},
									{
										icon: 'lucide:clock',
										name: ctx.t('app.payroll.export_overtime'),
										run: () => exportRunOvertimeReport(hrCtx, [record.id])
									}
								]
							: []
				}}
				columns={[
					'employee_id',
					{
						field: 'basic_earnings',
						kind: MONEY,
						card_label: ctx.t('payslip.card_basic')
					},
					{
						field: 'gross_earnings',
						kind: MONEY,
						card_label: ctx.t('payslip.card_gross')
					},
					{ field: 'net_pay', kind: MONEY, card_label: ctx.t('payslip.card_net') },
					{ field: 'total_deductions', kind: MONEY },
					{ field: 'employer_cost', kind: MONEY }
				]}
			/>
		</Stack>
	{/if}
</RecordShell>
