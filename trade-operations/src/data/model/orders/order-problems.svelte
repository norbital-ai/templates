<script lang="ts" module>
	import type { Id, Row } from '@norbital-ai/fuselage';
	import type { OrderCreditWarning } from '../../../service/credit_release/+service.js';

	export type OrderRelease = {
		readonly id: Id<'credit_releases'>;
		readonly fid: string;
		readonly bill_number: string;
		readonly source_status: Row<'credit_releases'>['source_status'];
		readonly approval_status: Row<'credit_releases'>['approval_status'];
		readonly $approval?: Row<'credit_releases'>['$approval'];
	};
	type Problem = {
		readonly key: string;
		readonly text: string;
		/** The credit release it is about, to open. */
		readonly release?: Id<'credit_releases'>;
	};
</script>

<script lang="ts">
	// What is wrong with an order, one line each, behind an icon and their count on the heading of its lines: a record that
	// could not be read, the customer's credit, goods that will not be there, and more than the team may sell that day.
	// The server refuses the last; the others are the reader's to judge.
	import type { ModelPageContext } from '@norbital-ai/fuselage/page';
	import { Button, format, Icon, Popover } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { releaseStatus } from '../../../service/credit_release/+service.js';
	import type { OrderImpact } from '../../../lib/order-impact.svelte.js';
	import { sellingLimit, type SellingNow } from '../../../lib/selling-limit.svelte.js';

	let {
		ctx,
		impact,
		selling,
		failure,
		credit,
		releases
	}: {
		ctx: ModelPageContext<'orders'>;
		impact: OrderImpact;
		/** What the form would sell; `null` while it writes nothing. */
		selling: SellingNow | null;
		/** Why a record of the order could not be read. */
		failure: string | null;
		credit: OrderCreditWarning | null;
		/** Deliveries of it that Kingdee holds for credit. */
		releases: readonly OrderRelease[];
	} = $props();

	const releaseOpenCtx = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales',
			'sales_all_orders',
			'procurement_all_orders',
			'logistics',
			'$approval'
		)
	);
	const limit = sellingLimit(ctx, () => selling);
	const day = (value: string) => format({ kind: 'date' }, value, { locale: ctx.locale });
	const problems = $derived.by((): readonly Problem[] => {
		const found: Problem[] = [];
		if (failure !== null) found.push({ key: 'failure', text: failure });
		for (const row of impact.rows ?? [])
			if (row.part === 'own' && row.short)
				found.push({
					key: row.$id,
					text: [row.product, row.answer, row.date === null ? null : day(row.date)]
						.filter(Boolean)
						.join(' · ')
				});
		if (limit.over)
			found.push({
				key: 'limit',
				text: ctx.t('errors.selling_limit', { ...limit.over, day: day(limit.over.day) })
			});
		else if (limit.error) found.push({ key: 'limit', text: ctx.t('component.order_limit_unread') });
		if (credit) {
			const money = (value: string | null) =>
				value === null
					? '—'
					: format({ kind: 'money' }, value, { locale: ctx.locale, currency: credit.currency });
			if (credit.held) found.push({ key: 'held', text: ctx.t('component.order_credit_hold') });
			if (credit.currentOver !== null)
				found.push({
					key: 'credit',
					text: ctx.t('component.order_credit_over_limit', {
						amount: money(credit.currentOver),
						limit: money(credit.creditLimit),
						used: money(credit.creditUsed)
					})
				});
			else if (credit.projectedOver !== null)
				found.push({
					key: 'credit',
					text: ctx.t('component.order_credit_projected_breach', {
						amount: money(credit.projectedOver),
						limit: money(credit.creditLimit),
						used: money(credit.projectedUsed)
					})
				});
		}
		for (const release of releases)
			found.push({
				key: release.id,
				text: ctx.t('component.order_credit_releases_alert', {
					bill: release.bill_number,
					status: ctx.t(`models.credit_releases.fields.status.${releaseStatus(release)}`)
				}),
				release: release.id
			});
		return found;
	});
	const label = $derived(ctx.t('component.order_problems', { count: problems.length }));
</script>

{#if problems.length > 0}
	<Popover.Root>
		<Popover.Trigger
			class="inline-flex h-8 items-center gap-1 rounded-sm px-1.5 text-sm font-medium tabular-nums text-destructive transition-colors hover:bg-accent active:bg-accent pointer-coarse:h-9"
			aria-label={label}
		>
			<Icon name="lucide:circle-alert" class="size-4 shrink-0" />
			{problems.length}
			<Icon name="lucide:chevron-down" class="size-4 shrink-0" />
		</Popover.Trigger>
		<Popover.Content
			align="end"
			max_width={360}
			collision_padding={8}
			class="max-w-full wrap-anywhere"
		>
			<Stack gap="sm">
				{#each problems as { key, text, release } (key)}
					<Cluster align="center" justify="between" gap="xs">
						<p class="min-w-0 flex-1 text-sm text-destructive">{text}</p>
						{#if release && releaseOpenCtx !== null}
							<Button
								variant="outline"
								class="shrink-0"
								onclick={() => releaseOpenCtx.open('credit_releases', release)}
							>
								{ctx.t('component.order_credit_open_release')}
							</Button>
						{/if}
					</Cluster>
				{/each}
			</Stack>
		</Popover.Content>
	</Popover.Root>
{/if}
