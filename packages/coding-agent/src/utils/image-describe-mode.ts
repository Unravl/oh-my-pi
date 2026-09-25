/**
 * When attached images get a hidden vision-role description.
 *
 * `auto` (default) describes only when the active model cannot take image
 * input, matching the old `images.describeForTextModels` boolean. `always`
 * also describes when the active model is vision-capable, so
 * `modelRoles.vision` runs on every attach. `off` never describes.
 * `images.blockImages` wins over every mode.
 */
import type { Model } from "@oh-my-pi/pi-ai";
import type { Settings } from "../config/settings";
import { cfgImagesBlockImages } from "../modes/settings";
import { cfgImagesDescribeMode } from "../session/settings";

export type ImageDescribeMode = "auto" | "always" | "off";

export const IMAGE_DESCRIBE_MODES = ["auto", "always", "off"] as const;

/** Minimal session surface needed to resolve the describe-on-attach gate. */
export interface ImageDescribeModeContext {
	settings: Settings;
	model?: Pick<Model, "input">;
}

/**
 * Whether a just-attached image should be described by the vision-role model
 * and injected as a hidden companion. The image itself stays on the visible
 * user message; a vision-capable active model still receives the pixels.
 */
export function shouldDescribeAttachedImages(session: ImageDescribeModeContext): boolean {
	if (cfgImagesBlockImages.get(session.settings)) return false;
	const mode = cfgImagesDescribeMode.get(session.settings);
	if (mode === "off") return false;
	if (mode === "always") return true;
	return !!session.model && !session.model.input.includes("image");
}
