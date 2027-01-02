<script lang="ts">
	import type { Json } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Icon, Section } from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		checkReason,
		type Check,
		type CheckMessageKey
	} from '../../../service/checks/+service.js';
	import type { DocumentType } from '../../../service/document_type/+service.js';
	import type { Place } from '../../../service/reading/+service.js';
	import { corrected, valuesOf, type Correction } from '../../../service/values/+service.js';
	import { shown } from '../../../lib/shown.js';

	let {
		ctx,
		checks,
		places,
		rules,
		sections,
		extracted,
		corrections,
		selected,
		on_select,
		on_select_path
	}: {
		ctx: PageContext;
		checks: readonly Check[];
		places: readonly Place[];
		rules: NonNullable<DocumentType['rules']>;
		sections: DocumentType['sections'];
		extracted: Json;
		corrections: readonly Correction[];
		selected: string | null;
		on_select(check: Check): void;
		on_select_path(path: string): void;
	} = $props();
	const t = ctx.t;

	const values = $derived(valuesOf(sections, corrected(extracted, corrections)));
	const order = { fail: 0, warn: 1, pass: 2 } as const;
	const open = $derived(
		checks
			.filter((check) => check.status !== 'pass')
			.toSorted((a, b) => order[a.status] - order[b.status])
	);
	const passed = $derived(checks.filter((check) => check.status === 'pass'));
	const LOOK = {
		fail: { icon: 'lucide:circle-x', class: 'text-destructive' },
		warn: { icon: 'lucide:triangle-alert', class: 'text-tone-warning-text' },
		pass: { icon: 'lucide:circle-check', class: 'text-tone-success-text' }
	} as const;

	const inRule = (check: Check) => {
		const formula = rules.find((rule) => rule.name === check.name)?.formula ?? '';
		const named = new Set(formula.match(/[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*/g));
		return check.kind === 'rule' ? values.filter((value) => named.has(value.path)) : [];
	};
	const translateCheck = (
		key: CheckMessageKey,
		words?: { readonly code: string; readonly read: string; readonly reference: string }
	) => (words === undefined ? t(key) : t(key, words));
	const why = (check: Check) => checkReason(check, translateCheck);
	const placeOf = (check: Check) => {
		const path = check.kind === 'semantic' ? `check:${check.name}` : check.path;
		return places.find((place) => place.path === path);
	};
</script>

{#snippet row(check: Check)}
	{@const place = placeOf(check)}
	{@const look = LOOK[check.status]}
	{@const facts = check.status === 'pass' ? [] : inRule(check)}
	{@const explanation = why(check)}
	<li
		class={[
			'rounded-sm px-2 py-2',
			place !== undefined && place.path === selected && 'bg-accent/60'
		]}
	>
		<Inline gap="sm" align="start">
			<Icon name={look.icon} class={`size-4 shrink-0 translate-y-0.5 ${look.class}`} />
			<Stack gap="xs" size="fill">
				<p class="min-w-0 text-sm font-medium break-words">
					{check.name}
					{#if check.kind === 'semantic'}
						<span class="text-meta">{t('check.judged')}</span>
					{/if}
				</p>
				{#if explanation !== ''}<p class="text-meta min-w-0 break-words">{explanation}</p>{/if}
				{#each facts as value (value.path)}
					<Inline
						as="button"
						type="button"
						gap="sm"
						align="center"
						justify="between"
						class="text-meta hover:border-border hover:text-foreground active:bg-accent w-full rounded-sm border border-border/70 bg-surface-subtle/50 px-2.5 py-1.5 text-left transition-colors"
						onclick={() => on_select_path(value.path)}
					>
						<span class="min-w-0 break-words">{value.section} · {value.field.title}</span>
						<Inline gap="xs" align="center" class="shrink-0">
							<span class="text-foreground tabular-nums">{shown(value, ctx)}</span>
							<Icon name="lucide:chevron-right" class="size-3.5 opacity-60" />
						</Inline>
					</Inline>
				{/each}
				{#if place?.quote}
					<Inline
						as="button"
						type="button"
						gap="sm"
						align="center"
						justify="between"
						class="text-meta hover:border-border hover:text-foreground active:bg-accent w-full min-w-0 rounded-sm border border-border/70 bg-surface-subtle/50 px-2.5 py-1.5 text-left transition-colors"
						onclick={() => on_select(check)}
					>
						<span class="min-w-0 break-words">
							“{place.quote}” · {t('viewer.on_page', { page: place.page })}
						</span>
						<Icon name="lucide:chevron-right" class="size-3.5 shrink-0 opacity-60" />
					</Inline>
				{:else if place !== undefined}
					<Inline
						as="button"
						type="button"
						gap="sm"
						align="center"
						justify="between"
						class="text-meta hover:border-border hover:text-foreground active:bg-accent w-full rounded-sm border border-border/70 bg-surface-subtle/50 px-2.5 py-1.5 text-left transition-colors"
						onclick={() => on_select(check)}
					>
						<span>{t('values.show', { page: place.page })}</span>
						<Icon name="lucide:chevron-right" class="size-3.5 shrink-0 opacity-60" />
					</Inline>
				{/if}
			</Stack>
		</Inline>
	</li>
{/snippet}

<Bound pad="xs">
	<Stack gap="md">
		{#if checks.length === 0}
			<p class="text-meta">{t('check.none')}</p>
		{:else if open.length === 0}
			<Inline gap="sm" align="center">
				<Icon name="lucide:circle-check" class="text-tone-success-text size-4 shrink-0" />
				<p class="text-sm font-medium">{t('check.all_passed')}</p>
			</Inline>
			<ul class="divide-y">
				{#each passed as check, index (index)}{@render row(check)}{/each}
			</ul>
		{:else}
			<ul class="divide-y">
				{#each open as check, index (index)}{@render row(check)}{/each}
			</ul>
		{/if}
		{#if open.length > 0 && passed.length > 0}
			<Section
				icon="lucide:circle-check"
				name="passed"
				title={t('check.passed', { count: passed.length })}
				default_open={false}
				first
			>
				<ul class="divide-y">
					{#each passed as check, index (index)}{@render row(check)}{/each}
				</ul>
			</Section>
		{/if}
	</Stack>
</Bound>
