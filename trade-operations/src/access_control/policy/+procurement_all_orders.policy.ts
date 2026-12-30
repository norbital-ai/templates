import { policy } from '@norbital-ai/fuselage';
import { everyRecord } from '../../service/order_review/+service.js';

/** Procurement team role with read-only visibility across every order and ledger; commission stays personal. */
export default policy({
	audience: 'member',
	extends: ['procurement'],
	description:
		'Procurement commercial work with read-only visibility across all orders and ledgers. Commission stays personal.',
	grants: everyRecord
});
