// What a commission run comes to, a currency at a time, as a page says it.
import type { Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { format } from '@norbital-ai/ui';
import { BigDecimal } from 'effect';

/** `SGD 1,200.00 · CNY 3,400.00`; a dash where nobody is paid. */
export const payTotals = (
	ctx: PageContext,
	statements: readonly Pick<Row<'commission_statements'>, 'currency' | 'amount'>[] = []
) =>
	[...Map.groupBy(statements, ({ currency }) => currency)]
		.map(([currency, paid]) =>
			format(
				{ kind: 'money' },
				BigDecimal.format(
					BigDecimal.sumAll(paid.map(({ amount }) => BigDecimal.fromStringUnsafe(amount)))
				),
				{ locale: ctx.locale, currency }
			)
		)
		.join(' · ') || '—';
