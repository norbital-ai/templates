import type { Point } from './matching.js';

/** The signed-in provider session owns live GPS tracking; My Day reads this reactive state. */
export const providerLocation: {
	here: Point | null;
	state: 'paused' | 'locating' | 'denied' | 'unavailable' | 'sharing';
} = $state({
	here: null,
	state: 'paused'
});
