import { seeder } from '@norbital-ai/fuselage';

/** Demo seed tree binding for `fuselage seed`. */
export default seeder({
	bank: {
		tree: 'on-demand-services',
		start: ['publish_openings', 'check_drives', 'eta_watch', 'shift_watch']
	}
});
