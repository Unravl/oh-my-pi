/**
 * Regression tests for the attach-image describe tri-state (`images.describeMode`),
 * the auto/always/off gate against model vision capability, and the legacy
 * `images.describeForTextModels` → `images.describeMode` migration.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Model } from "@oh-my-pi/pi-ai";
import { Settings } from "../src/config/settings";
import { shouldDescribeAttachedImages } from "../src/utils/image-describe-mode";

const visionModel = { provider: "kimi-code", id: "k3", input: ["text", "image"] } as unknown as Model;
const textModel = { provider: "openai", id: "gpt-x", input: ["text"] } as unknown as Model;

function describeFor(overrides: Record<string, unknown>, model: Model | undefined): boolean {
	const settings = Settings.isolated(overrides);
	return shouldDescribeAttachedImages({ settings, model });
}

describe("shouldDescribeAttachedImages", () => {
	test("auto describes for text-only models", () => {
		expect(describeFor({}, textModel)).toBe(true);
	});

	test("auto skips image-capable models", () => {
		expect(describeFor({}, visionModel)).toBe(false);
	});

	test("auto skips when the active model is unresolved", () => {
		expect(describeFor({}, undefined)).toBe(false);
	});

	test("always describes even for image-capable models", () => {
		expect(describeFor({ "images.describeMode": "always" }, visionModel)).toBe(true);
	});

	test("always describes for text-only models", () => {
		expect(describeFor({ "images.describeMode": "always" }, textModel)).toBe(true);
	});

	test("off suppresses description even for text-only models", () => {
		expect(describeFor({ "images.describeMode": "off" }, textModel)).toBe(false);
	});

	test("blockImages wins over always", () => {
		expect(describeFor({ "images.describeMode": "always", "images.blockImages": true }, visionModel)).toBe(false);
	});

	test("blockImages wins over auto for text-only models", () => {
		expect(describeFor({ "images.blockImages": true }, textModel)).toBe(false);
	});
});

describe("images.describeForTextModels migration", () => {
	test("true migrates to auto", () => {
		const settings = Settings.isolated({ "images.describeForTextModels": true });
		expect(settings.get("images.describeMode")).toBe("auto");
	});

	test("false migrates to off", () => {
		const settings = Settings.isolated({ "images.describeForTextModels": false });
		expect(settings.get("images.describeMode")).toBe("off");
	});

	test("explicit mode wins over a stale legacy key", () => {
		const settings = Settings.isolated({
			"images.describeForTextModels": false,
			"images.describeMode": "always",
		});
		expect(settings.get("images.describeMode")).toBe("always");
	});

	describe("flat dotted key in config.yml", () => {
		let agentDir: string;
		afterEach(() => {
			if (agentDir) fs.rmSync(agentDir, { recursive: true, force: true });
		});

		test("flat describeForTextModels false migrates to off", async () => {
			agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-describe-mode-"));
			fs.writeFileSync(path.join(agentDir, "config.yml"), '"images.describeForTextModels": false\n');
			const settings = await Settings.loadReadOnly({ agentDir, cwd: agentDir });
			expect(settings.get("images.describeMode")).toBe("off");
		});

		test("nested describeForTextModels true migrates to auto", async () => {
			agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-describe-mode-"));
			fs.writeFileSync(path.join(agentDir, "config.yml"), "images:\n  describeForTextModels: true\n");
			const settings = await Settings.loadReadOnly({ agentDir, cwd: agentDir });
			expect(settings.get("images.describeMode")).toBe("auto");
		});

		test("flat explicit mode survives alongside a flat legacy key", async () => {
			agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-describe-mode-"));
			fs.writeFileSync(
				path.join(agentDir, "config.yml"),
				'"images.describeForTextModels": false\n"images.describeMode": "always"\n',
			);
			const settings = await Settings.loadReadOnly({ agentDir, cwd: agentDir });
			expect(settings.get("images.describeMode")).toBe("always");
		});
	});
});
