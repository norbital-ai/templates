import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { readTradeLines } from '../../../integration/kingdee/trade-lines.js';

export default sync('trade_lines', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readTradeLines(instance, cursor, ctx, local_unchanged), instance);
	}
});
