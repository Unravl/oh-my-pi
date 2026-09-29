/**
 * Fork-local additions to upstream advisor shapes, kept out of `advise-tool.ts`
 * via module augmentation.
 */
declare module "@oh-my-pi/pi-tui/chat/messages" {
	interface AdvisorNote {
		/**
		 * FORK(advisor-marker): display selector of the model that produced this note
		 * (`provider/id[@upstream][:effort]`). Display-only: never serialized into
		 * the agent-facing `<advisory>` bytes.
		 */
		model?: string;
	}
}

export {};
