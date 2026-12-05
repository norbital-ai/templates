import { Option, Schema } from 'effect';

const IntegrationStatus = Schema.Struct({
	state: Schema.Literals([
		'unpaired',
		'connecting',
		'pairing',
		'connected',
		'reconnecting',
		'error'
	])
});
const decodeIntegrationStatus = Schema.decodeUnknownOption(IntegrationStatus);

/** Whether a `sys_integration.status` JSON payload reports a connected instance. */
export const isConnected = (status: unknown): boolean =>
	Option.match(decodeIntegrationStatus(status), {
		onNone: () => false,
		onSome: (decoded) => decoded.state === 'connected'
	});
