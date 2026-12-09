import type { PageContext } from '@norbital-ai/fuselage/page';
import { written, type Value } from '../../../lib/values.js';

/** A value as a person reads it. */
export const shown = (value: Pick<Value, 'value' | 'field'>, ctx: PageContext) =>
	written(value, ctx.locale, { yes: ctx.t('values.yes'), no: ctx.t('values.no') });
