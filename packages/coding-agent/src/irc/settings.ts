import { register } from "../config/registry";

export const cfgIrcTimeoutMs = register({
	id: "irc.timeoutMs",
	type: "number",
	default: 120_000,
	ui: {
		tab: "tools",
		group: "Execution",
		label: "IRC Timeout",
		description: "Milliseconds to wait for an awaited agent:// message reply; 0 disables the timeout",
		options: [
			{ value: "0", label: "Disabled" },
			{ value: "30000", label: "30 seconds" },
			{ value: "60000", label: "1 minute" },
			{ value: "120000", label: "2 minutes" },
			{ value: "300000", label: "5 minutes" },
		],
	},
});
