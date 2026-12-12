<script lang="ts">
	/**
	 * Terminate: a stint's last day and its exit answers, with the final settlement of the person's loans, in one write.
	 */
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Editor, FieldControl, Sheet, type Kind } from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		accountsOf,
		latestLeft
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import type { Json } from '../../foundation.js';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import type { StintRow } from './person_read.svelte.js';
	import { saved } from './save.js';
	import { loansRead, outstandingOf, recoverLoans } from './stint_loans.js';

	let { ctx, stint, onclose }: { ctx: PageContext; stint: StintRow; onclose: () => void } =
		$props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const today = ctx.clock('day').today;
	const paid = paidPeriods(ctx);
	const EXIT_GROUNDS = [
		'RETRENCHMENT',
		'RETIREMENT',
		'RESIGNATION',
		'DISMISSAL',
		'MISCONDUCT_DISMISSAL',
		'END_OF_CONTRACT',
		'MUTUAL',
		'DEATH',
		'UNILATERAL',
		'BREACH_BY_EMPLOYER'
	] as const;
	const EXIT_GROUND: Kind = { kind: 'enum', values: [...EXIT_GROUNDS], optional: true };

	let lastDay = $state<PlainDate | null>(stint.effective_range.to ?? today);
	let finalPayDueOn = $state<PlainDate | null>(stint.final_pay_due_on ?? null);
	let exitGround = $state<(typeof EXIT_GROUNDS)[number] | null>(stint.exit_ground ?? null);
	let encashLeave = $state(stint.encash_leave !== false);
	let note = $state(stint.reason ?? '');
	type SubmitState = { readonly _tag: 'idle' } | { readonly _tag: 'saving' };
	let submit = $state<SubmitState>({ _tag: 'idle' });
	const saving = $derived(submit._tag === 'saving');

	const held = ctx.query({
		employee_balance: {
			where: { employee_id: { eq: stint.employee_id } },
			fields: ['account'],
			limit: 1
		},
		loan_catalog_entry: {
			where: { employment_id: { eq: stint.id } },
			fields: ['id', 'quantity'],
			limit: 10000
		},
		loan_catalog_entry_repayment: {
			where: { employment_id: { eq: stint.id } },
			fields: ['loan_id', 'amount', 'payroll_run_id'],
			limit: 10000
		}
	});
	const lastDayInvalid = $derived(lastDay === null || lastDay < stint.effective_range.from);
	const leaveDays = $derived(
		latestLeft(accountsOf(held.current?.employee_balance.rows[0]?.account), 'leave', 'ANNUAL_LEAVE')
	);
	const outstandingLoans = $derived(
		outstandingOf(
			held.current?.loan_catalog_entry.rows ?? [],
			held.current?.loan_catalog_entry_repayment.rows ?? []
		)
	);
	const valid = $derived(held.current !== undefined && note.trim() !== '' && !lastDayInvalid);

	function commit() {
		const day = lastDay;
		if (!valid || saving || day === null) return;
		submit = { _tag: 'saving' };
		fork(
			saved(
				ctx,
				// a last day set or moved in a paid period amends it: HR is asked first, as the contract tab asks
				paid.question(
					[stint.effective_range.to, day].map((day) => ({ day, entity: stint.entity_id }))
				),
				() =>
					Effect.gen(function* () {
						const acts: Record<string, Json> = {
							...recoverLoans(yield* ctx.query(loansRead(stint.id)), stint, day),
							'employment.update': [
								{
									target: { id: stint.id, revision: stint.revision },
									set: {
										effective_range: { from: stint.effective_range.from, to: day },
										reason: note.trim(),
										...(finalPayDueOn === null ? {} : { final_pay_due_on: finalPayDueOn }),
										...(exitGround === null ? {} : { exit_ground: exitGround }),
										encash_leave: encashLeave
									}
								}
							]
						};
						return yield* ctx.act(acts);
					})
			).pipe(
				Effect.tap((done) => Effect.sync(() => done && onclose())),
				Effect.ensuring(Effect.sync(() => (submit = { _tag: 'idle' })))
			)
		);
	}
</script>

<Sheet
	open
	on_open_change={(open) => !open && !saving && onclose()}
	title={t('contract.terminate')}
>
	<Stack gap="md">
		<p class="text-sm text-muted-foreground">{t('contract.termination_help')}</p>
		<Grid minimum="compact">
			<FieldControl
				id="stint-last-day"
				label={t('contract.last_working_day')}
				{...lastDayInvalid ? { error: t('contract.last_day_invalid') } : {}}
			>
				<Editor
					{ctx}
					id="stint-last-day"
					name="last_day"
					kind={{ kind: 'date' }}
					value={lastDay}
					disabled={saving}
					on_change={(next) => (lastDay = next == null ? null : PlainDate.unsafe(String(next)))}
				/>
			</FieldControl>
			{#if outstandingLoans.length > 0}
				<Column span="all">
					<Stack gap="sm">
						<h3 class="font-medium">{t('contract.loan_recovery')}</h3>
						{#each outstandingLoans as item (item.row.id)}
							<p class="text-sm">{t('contract.loan_outstanding', { amount: item.amount })}</p>
						{/each}
						<p class="text-sm text-muted-foreground">{t('contract.recovery_notice')}</p>
					</Stack>
				</Column>
			{/if}
			<FieldControl id="stint-exit-ground" label={t('contract.exit_ground')}>
				<Editor
					{ctx}
					id="stint-exit-ground"
					name="exit_ground"
					kind={EXIT_GROUND}
					value={exitGround}
					disabled={saving}
					on_change={(next) =>
						(exitGround = EXIT_GROUNDS.find((ground) => ground === next) ?? null)}
				/>
			</FieldControl>
			<FieldControl
				id="stint-encash-leave"
				label={t('contract.encash_leave')}
				help={encashLeave
					? t('contract.leave_encash_preview', { days: leaveDays })
					: t('contract.leave_not_encashed')}
			>
				<Editor
					{ctx}
					id="stint-encash-leave"
					name="encash_leave"
					kind={{ kind: 'bool' }}
					value={encashLeave}
					disabled={saving}
					on_change={(next) => (encashLeave = next === true)}
				/>
			</FieldControl>
			<FieldControl id="stint-final-pay-due" label={t('contract.final_pay_due')}>
				<Editor
					{ctx}
					id="stint-final-pay-due"
					name="final_pay_due_on"
					kind={{ kind: 'date' }}
					value={finalPayDueOn}
					disabled={saving}
					on_change={(next) =>
						(finalPayDueOn = next == null ? null : PlainDate.unsafe(String(next)))}
				/>
			</FieldControl>
			<Column span="all">
				<FieldControl id="stint-reason" label={t('contract.reason')} wide>
					<Editor
						{ctx}
						id="stint-reason"
						name="reason"
						kind={{ kind: 'text' }}
						value={note}
						disabled={saving}
						on_change={(next) => (note = next == null ? '' : String(next))}
					/>
				</FieldControl>
			</Column>
		</Grid>
		<Cluster gap="sm" justify="end">
			<Button variant="outline" disabled={saving} onclick={onclose}>{t('component.cancel')}</Button>
			<Button disabled={saving || !valid} onclick={commit}>{t('contract.terminate')}</Button>
		</Cluster>
	</Stack>
</Sheet>
