<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { DateTime, Duration } from 'effect';

	let {
		ctx,
		start
	}: {
		ctx: Pick<PageContext, 'clock' | 't' | 'locale'>;
		start: string;
	} = $props();

	const clock = $derived(ctx.clock('minute'));
	const now = $derived(DateTime.makeUnsafe(clock.now));
	const minutes = $derived(
		Math.ceil(Math.abs(Duration.toMinutes(DateTime.distance(now, DateTime.makeUnsafe(start)))))
	);
	const hourFormat = $derived.by(
		() =>
			new Intl.NumberFormat(ctx.locale, {
				style: 'unit',
				unit: 'hour',
				unitDisplay: 'narrow'
			})
	);
	const minuteFormat = $derived.by(
		() =>
			new Intl.NumberFormat(ctx.locale, {
				style: 'unit',
				unit: 'minute',
				unitDisplay: 'narrow'
			})
	);
	const time = $derived.by(() => {
		const left = Duration.minutes(minutes);
		return `${hourFormat.format(Math.trunc(Duration.toHours(left)))} ${minuteFormat.format(Duration.parts(left).minutes)}`;
	});
	const overdue = $derived(!DateTime.isLessThan(now, DateTime.makeUnsafe(start)));
</script>

<span
	role="timer"
	class={overdue || minutes <= 90
		? 'whitespace-nowrap text-meta tabular-nums text-tone-warning-text'
		: 'whitespace-nowrap text-meta tabular-nums text-muted-foreground'}
>
	{ctx.t(overdue ? 'app.recovery.overdue' : 'app.recovery.before_start', { time })}
</span>
