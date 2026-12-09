<!--
@component
A document's checks, those to look at first. Choosing one shows its place in the files.
-->
<script lang="ts">
	import type { Json } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Icon, Section } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Check } from '../../../lib/checks.js';
	import type { DocumentType } from '../../../lib/document-type.js';
	import type { Place } from '../../../lib/reading.js';
	import { corrected, valuesOf, type Correction } from '../../../lib/values.js';
	import { shown } from './shown.js';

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

	/** The values a rule's formula names. */
	const inRule = (check: Check) => {
		const formula = rules.find((rule) => rule.name === check.name)?.formula ?? '';
		const named = new Set(formula.match(/[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*/g));
		return check.kind === 'rule' ? values.filter((value) => named.has(value.path)) : [];
	};
	const why = (check: Check): string => {
		const { code, read, reference } = check;
		const words = { code: code ?? '', read: read ?? '', reference: reference ?? '' };
		switch (check.problem) {
			case 'no_value':
				return check.kind === 'rule'
					? t('check.rule_unread')
					: check.kind === 'lookup'
						? t('check.lookup_unread')
						: t('check.missing');
			case 'broken':
				return check.detail ?? t('check.broken');
			case 'no_code':
				return t('check.no_code');
			case 'not_listed':
				return t('check.not_listed', words);
			case 'no_reference':
				return t('check.no_reference', words);
			case 'not_a_number':
				return t('check.not_a_number', words);
			case 'different':
				return t('check.different', words);
			case 'too_high':
				return t('check.too_high', words);
			case 'too_low':
				return t('check.too_low', words);
			case 'too_far':
				return t('check.too_far', words);
			case 'not_answered':
				return [t('check.not_answered'), check.detail].filter(Boolean).join(' ');
			case 'no_evidence':
				return [t('check.no_evidence'), check.detail].filter(Boolean).join(' ');
			case 'unreadable':
				return [t('check.unreadable'), check.detail].filter(Boolean).join(' ');
			default:
				return (
					check.detail ??
					(read != null && reference != null ? t('check.agrees', words) : (code ?? ''))
				);
		}
	};
	const placeOf = (check: Check) => {
		const path = check.kind === 'semantic' ? `check:${check.name}` : check.path;
		return places.find((place) => place.path === path);
	};
</script>

{#snippet row(check: Check)}
	{@const place = placeOf(check)}
	{@const look = LOOK[check.status]}
	{@const facts = check.status === 'pass' ? [] : inRule(check)}
	<li
		class={[
			'rounded-sm px-2 py-2',
			place !== undefined && place.path === selected && 'bg-accent/60'
		]}
	>
		<Inline gap="sm" align="start">
			<Icon name={look.icon} class={`mt-0.5 size-4 shrink-0 ${look.class}`} />
			<div class="min-w-0 flex-1">
				<Stack gap="xs">
					<p class="text-sm font-medium">
						{check.name}
						<span class="text-meta font-normal">
							{check.kind === 'semantic' ? t('check.judged') : ''}
						</span>
					</p>
					{#if why(check) !== ''}<p class="text-meta">{why(check)}</p>{/if}
					{#each facts as value (value.path)}
						<button
							type="button"
							class="text-meta [--hit-target:2rem] hover:text-foreground flex w-full justify-between gap-4 text-left"
							onclick={() => on_select_path(value.path)}
						>
							<span>{value.section} · {value.field.title}</span>
							<span class="text-foreground tabular-nums">{shown(value, ctx)}</span>
						</button>
					{/each}
					{#if place?.quote}
						<button
							type="button"
							class="text-meta [--hit-target:2rem] hover:text-foreground text-left"
							onclick={() => on_select(check)}
						>
							“{place.quote}” · {t('viewer.on_page', { page: place.page })}
						</button>
					{:else if place !== undefined}
						<button
							type="button"
							class="text-meta [--hit-target:2rem] hover:text-foreground text-left underline underline-offset-4"
							onclick={() => on_select(check)}
						>
							{t('values.show', { page: place.page })}
						</button>
					{/if}
				</Stack>
			</div>
		</Inline>
	</li>
{/snippet}

<Stack gap="md" class="pb-4">
	{#if checks.length === 0}
		<p class="text-meta">{t('check.none')}</p>
	{:else if open.length === 0}
		<Inline gap="sm" align="center">
			<Icon name="lucide:circle-check" class="text-tone-success-text size-4" />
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
