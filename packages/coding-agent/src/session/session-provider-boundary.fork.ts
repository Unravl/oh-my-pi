/**
 * Fork-local `images.describeMode` handling for the session/provider boundary.
 *
 * `auto` is upstream's behavior (describe only for models that cannot take image
 * input), so `SessionProviderBoundary.buildImageDescriptionNotice` keeps its own
 * gate for it. `off` never describes; `always` describes for every model with the
 * vision-role model and reports which model did it.
 */
import type { ImageContent, Model, TextContent } from "@oh-my-pi/pi-ai";
import { logger } from "@oh-my-pi/pi-utils";
import { formatModelString } from "../config/model-resolver";
import { cfgImagesBlockImages } from "../modes/settings";
import {
	type DescribeAttachedImagesDeps,
	describeAttachedImagesForTextModel,
	resolveVisionModel,
} from "../utils/image-vision-fallback";
import type { CustomMessage } from "./messages";
import { IMAGE_ATTACHMENT_DESCRIPTION_TYPE } from "./queued-messages";
import type { SessionProviderBoundaryHost } from "./session-provider-boundary";
import { cfgImagesDescribeMode } from "./settings";

declare module "./session-provider-boundary" {
	interface SessionProviderBoundaryHost {
		/** FORK(image-describe): user-visible notice sink for vision-role reporting. */
		emitNotice?(level: "info" | "warning" | "error", message: string, source?: string): void;
	}
}

/**
 * FORK(image-describe): the description notice for non-`auto` describe modes, or `undefined`
 * when the mode is `auto` and upstream's text-model gate applies.
 */
export function forkImageDescriptionNotice(
	host: SessionProviderBoundaryHost,
	normalizedImages: ImageContent[],
	signal: AbortSignal | undefined,
): Promise<CustomMessage | undefined> | undefined {
	const mode = cfgImagesDescribeMode.get(host.settings);
	if (mode === "auto") return undefined;
	if (mode === "off") return Promise.resolve(undefined);
	return describeAlways(host, normalizedImages, signal);
}

async function describeAlways(
	host: SessionProviderBoundaryHost,
	normalizedImages: ImageContent[],
	signal: AbortSignal | undefined,
): Promise<CustomMessage | undefined> {
	const model = host.model();
	if (!model || cfgImagesBlockImages.get(host.settings)) return undefined;
	const deps: DescribeAttachedImagesDeps = {
		activeModel: model,
		modelRegistry: host.modelRegistry,
		settings: host.settings,
		localProtocolOptions: host.localProtocolOptions(),
		activeModelString: formatModelString(model),
		telemetryConfig: host.agent.telemetry,
		sessionId: host.sessionId(),
	};
	let blocks: TextContent[];
	try {
		blocks = await describeAttachedImagesForTextModel(normalizedImages, deps, signal);
	} catch (error) {
		logger.warn("image attachment vision fallback failed; image left undescribed", {
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
	if (blocks.length === 0) return undefined;
	reportVisionRole(host, resolveVisionModel(deps), blocks.length);
	return {
		role: "custom",
		customType: IMAGE_ATTACHMENT_DESCRIPTION_TYPE,
		content: blocks,
		display: false,
		attribution: "user",
		timestamp: Date.now(),
	};
}

function reportVisionRole(host: SessionProviderBoundaryHost, visionModel: Model | undefined, count: number): void {
	if (!visionModel) {
		host.emitNotice?.(
			"warning",
			"images.describeMode is always, but modelRoles.vision is unset or not vision-capable.",
			"images",
		);
		return;
	}
	const label = formatModelString(visionModel);
	host.emitNotice?.(
		"info",
		count === 1 ? `Vision role ${label} described 1 image.` : `Vision role ${label} described ${count} images.`,
		"images",
	);
}
