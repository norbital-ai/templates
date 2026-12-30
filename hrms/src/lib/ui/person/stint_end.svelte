<script lang="ts">
	/**
	 * Terminate: a stint's last day and the exit it ends in, in one write. The stint's own write settles the person's
	 * loans; the sheet shows what each still owes as that write will find it.
	 */
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Editor, FieldControl, Sheet, use_act } from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal } from 'effect';
	import { asked } from '../asked.js';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import ExitAnswers, { type ExitAnswers as Answers } from './exit_answers.svelte';
	import { lastDayOf } from './last_day.svelte.js';
	import type { PersonRead, StintRow } from './person_read.svelte.js';

	let {
		ctx,
		read,
		stint,
		onclose
	}: {
		ctx: PageContext<'entity_hr_controller' | 'hr_controller' | 'hr_manager'>;
		read: PersonRead;
		stint: StintRow;
		onclose: () => void;
	} = $props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const today = ctx.clock('day').today;
	const paid = paidPeriods(ctx);
	// a stint whose exit is dated ahead opens on the answers it holds
	const exit = stint.ending?.kind === 'exit' ? stint.ending : null;

	let lastDay = $state<PlainDate | null>(stint.effective_range.to ?? today);
	let answers = $state<Answers>({
		ground: exit?.ground ?? null,
		encash_leave: exit?.encash_leave !== false,
		final_pay_due_on: exit?.final_pay_due_on ?? null,
		reason: exit?.reason ?? null
	});
	const ending = use_act(ctx);
	const saving = $derived(ending.pending);

	/** The leave left and what each loan still owes on the last day chosen: what final pay settles. */
	const found = lastDayOf(ctx, read, stint, () => lastDay);
	const lastDayInvalid = $derived(lastDay === null || lastDay < stint.effective_range.from);
	const reason = $derived((answers.reason ?? '').trim());
	const valid = $derived(found.ready && answers.ground != null && reason !== '' && !lastDayInvalid);

	function commit() {
		const day = lastDay;
		const { ground, final_pay_due_on: due } = answers;
		if (!valid || day === null || ground == null) return;
		// a last day set or moved in a paid period amends it: HR is asked first, as the contract tab asks
		asked(
			paid.question(
				[stint.effective_range.to, day].map((day) => ({
					day,
					entity: stint.entity_id,
					onwards: true as const
				}))
			),
			() =>
				ending.run(
					ctx.update.employment([
						{
							target: { id: stint.id, revision: stint.revision },
							set: {
								effective_range: { from: stint.effective_range.from, to: day },
								ending: {
									kind: 'exit',
									ground,
									encash_leave: answers.encash_leave !== false,
									...(due == null ? {} : { final_pay_due_on: due }),
									reason,
									...(exit?.loans_to == null ? {} : { loans_to: exit.loans_to })
								}
							}
						}
					]),
					{
						then: (outcome) => {
							if (outcome.kind === 'committed') onclose();
						}
					}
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
				id="stint-last_day"
				label={t('contract.last_working_day')}
				{...lastDayInvalid ? { error: t('contract.last_day_invalid') } : {}}
			>
				<Editor
					{ctx}
					id="stint-last_day"
					name="last_day"
					kind={{ kind: 'date' }}
					value={lastDay}
					disabled={saving}
					on_change={(next) => (lastDay = next == null ? null : PlainDate.unsafe(String(next)))}
				/>
			</FieldControl>
			{#if found.loans.length > 0}
				<Column span="all">
					<Stack gap="sm">
						<h3 class="font-medium">{t('contract.loan_recovery')}</h3>
						{#each found.loans as item (item.loan.id)}
							<p class="text-sm">
								{t('contract.loan_outstanding', { amount: BigDecimal.toNumberUnsafe(item.owed) })}
							</p>
						{/each}
						<p class="text-sm text-muted-foreground">{t('contract.recovery_notice')}</p>
					</Stack>
				</Column>
			{/if}
			<ExitAnswers
				{ctx}
				id="stint"
				value={answers}
				on_change={(next) => (answers = next)}
				disabled={saving}
				leave={answers.encash_leave !== false
					? t('contract.leave_encash_preview', { days: found.leaveDays })
					: t('contract.leave_not_encashed')}
			/>
		</Grid>
		<Cluster gap="sm" justify="end">
			<Button variant="outline" disabled={saving} onclick={onclose}>{t('component.cancel')}</Button>
			<Button disabled={saving || !valid} onclick={commit}>{t('contract.terminate')}</Button>
		</Cluster>
	</Stack>
</Sheet>
