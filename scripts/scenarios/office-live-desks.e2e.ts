import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

const SettingsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSettings = Schema.decodeEffect(SettingsJson);
const encodeSettings = Schema.encodeEffect(SettingsJson);

const threadRuntimeSettings = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settingsPath = (yield* Path.Path).join(T3_HOME, "userdata/settings.json");
  const original = yield* fs.readFileString(settingsPath);
  const settings = yield* decodeSettings(original);
  return {
    supervise: fs.writeFileString(
      settingsPath,
      yield* encodeSettings({ ...settings, defaultRuntimeMode: "approval-required" }),
    ),
    restore: fs.writeFileString(settingsPath, original),
  };
});

test(
  "Office shows live desks grouped by project and a desk opens its thread",
  WEB,
  async ({ t3, app, screen }) => {
    const settings = await runPromise(threadRuntimeSettings);
    try {
      // Supervised mode makes the approval recording wait for an answer, which holds its turn open.
      await runPromise(settings.supervise);
      const project = await t3.project("office-demo");
      await t3.thread({
        project,
        title: "Approval thread",
        messages: ["Please ask me before editing"],
        model: "approval",
      });
      await t3.thread({
        project,
        title: "Finished thread",
        messages: ["Say hello"],
        model: "multi-turn",
      });

      await t3.open("/settings/labs");
      await screen.getByRole("switch", "Office").check();

      await t3.open("/office");
      await expect(screen.getByRole("heading", { name: "office-demo" })).toBeVisible();
      await expect(screen.getByRole("link", { name: /Approval thread/ })).toBeVisible();
      await expect(screen.getByRole("link", { name: /Finished thread/ })).toBeVisible();
      await expect(screen.getByText("Needs you", { exact: true })).toBeVisible();
      await expect(screen.getByText("Shipped", { exact: true })).toBeVisible();
      await app.screenshot("office");

      await screen.getByRole("link", { name: /Approval thread/ }).tap();
      await expect(screen.getByRole("textbox").first()).toBeVisible();
    } finally {
      await runPromise(settings.restore);
    }
  },
);
