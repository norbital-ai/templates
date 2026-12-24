import type { PageContext } from '@norbital-ai/fuselage/page';
import { enum_text } from '@norbital-ai/ui';
import { LAW_ROWS } from '../../../data/model/jurisdiction/service/law.js';

/** What a family of the law's rows is called in Settings. */
export const familyLabel = (ctx: PageContext, family: string): string => {
	const rows = LAW_ROWS.find((name) => name === family);
	return rows === undefined ? enum_text(family) : ctx.t(`law_family.${rows}`);
};
