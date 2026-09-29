/**
 * When attached images get a hidden vision-role description (`images.describeMode`).
 *
 * `auto` (default) describes only when the active model cannot take image
 * input, matching the old `images.describeForTextModels` boolean. `always`
 * also describes when the active model is vision-capable, so
 * `modelRoles.vision` runs on every attach. `off` never describes.
 * `images.blockImages` wins over every mode. The gate itself lives in
 * `SessionProviderBoundary.buildImageDescriptionNotice`.
 */
export type ImageDescribeMode = "auto" | "always" | "off";

export const IMAGE_DESCRIBE_MODES = ["auto", "always", "off"] as const;
