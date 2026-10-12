// FORK(haiku-100k): seed-row wire id, authored as `request-model-id` in providers/<id>.kdl.
declare module "./types" {
	interface CompiledSeedModel {
		/** Wire id the request sends in place of `id`; absent when the row id is the wire id. */
		requestModelId?: string;
	}
}

export {};
