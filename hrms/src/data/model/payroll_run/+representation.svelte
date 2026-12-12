<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { fork } from '@norbital-ai/ui/effect';
	import {
		Button,
		confirm_action,
		Form,
		RecordShell,
		Table,
		use_act,
		type RecordView
	} from '@norbital-ai/ui';
	import { moneyKind } from '../../../lib/ui/format/money_kind.js';
	import { isHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import { exportRunOvertimeReport } from './service/exports/overtime_report_download.js';
	import { exportSalaryListing } from './service/exports/salary_listing_download.js';
	let { view, ctx }: { view: RecordView<'payroll_run'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const payment = use_act(ctx);
	/** Whether the viewer may mark the run paid, directly or through its approval. */
	const payable = $derived(
		view.mode !== 'create' &&
			[
				...(view.capabilities?.moves['state'] ?? []),
				...(view.capabilities?.proposal_moves['state'] ?? [])
			].includes('PAID')
	);
	const direct = $derived(
		view.mode !== 'create' && view.capabilities?.moves['state']?.includes('PAID') === true
	);
	const markLabel = $derived(ctx.t(direct ? 'app.payroll.mark_paid' : 'app.payroll.request_paid'));
	const markPaid = () => {
		if (record === null || !payable || payment.pending) return;
		const target = { id: record.id, revision: record.revision };
		fork(
			confirm_action({
				title: ctx.t(direct ? 'app.payroll.confirm_paid' : 'app.payroll.confirm_request', {
					number: record.run_number,
					period: record.period
				}),
				body: ctx.t('app.payroll.paid_effect'),
				confirm_label: markLabel
			}).pipe(
				Effect.map((agreed) => {
					if (!agreed || !payable || record?.id !== target.id) return;
					payment.run(ctx.act({ 'payroll_run.update': [{ target, set: { state: 'PAID' } }] }));
				})
			)
		);
	};
	// the run's company pays in its law's currency
	const company = $derived(
		record === null
			? null
			: ctx.query({
					entity: {
						where: { id: { eq: record.entity_id } },
						fields: ['settings_code'],
						limit: 1
					}
				})
	);
	const settingsCode = $derived(company?.current?.entity.rows[0]?.settings_code ?? null);
	const paidIn = $derived(
		settingsCode === null
			? null
			: ctx.query({
					jurisdiction: { where: { code: { eq: settingsCode } }, fields: ['currency'], limit: 1 }
				})
	);
	const MONEY = $derived(moneyKind(paidIn?.current?.jurisdiction.rows[0]?.currency));
</script>

{#snippet actions()}{#if payable}<Button disabled={payment.pending} onclick={markPaid}>
			{markLabel}
		</Button>{/if}{/snippet}
<RecordShell
	{ctx}
	of="payroll_run"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
	footer_actions={actions}
>
	{#if record === null}
		<Form {ctx} of="payroll_run" mode="create" values={view.mode === 'create' ? view.values : {}} />
	{:else}
		<Stack size="fill" gap="lg">
			<Form {ctx} of="payroll_run" mode="update" id={record.id} {record} size="content" />
			<Table
				{ctx}
				of="payslip"
				key="run-payslips"
				where={{ payroll_run_id: { eq: record.id } }}
				toolbar={{
					new: false,
					delete: false,
					title: ctx.t('v2.payslips'),
					actions: isHr(ctx)
						? [
								{
									icon: 'lucide:file-spreadsheet',
									name: ctx.t('app.payroll.export_listing'),
									run: () => exportSalaryListing(ctx, [record.id])
								},
								{
									icon: 'lucide:clock',
									name: ctx.t('app.payroll.export_overtime'),
									run: () => exportRunOvertimeReport(ctx, [record.id])
								}
							]
						: []
				}}
				columns={[
					'employee_id',
					{ field: 'basic_earnings', kind: MONEY },
					{ field: 'gross_earnings', kind: MONEY },
					{ field: 'net_pay', kind: MONEY },
					{ field: 'total_deductions', kind: MONEY },
					{ field: 'employer_cost', kind: MONEY }
				]}
			/>
		</Stack>
	{/if}
</RecordShell>
