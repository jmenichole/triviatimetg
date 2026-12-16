// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import 'dotenv/config';
import { TriviaBot } from './bot';
import { loadConfig } from './config';
import { Store } from './db';
import { loadQuestions } from './questions';
import { createWebServer } from './webServer';

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.vaultUsername) throw new Error('VAULT_USERNAME is required');
  const bank = loadQuestions(config.questionsPath);
  const store = Store.open(config.dbPath);
  const app = new TriviaBot(config, store, bank);
  // One HTTP port for the Mini App, its API and /healthz. Harmless when PUBLIC_URL is unset.
  const web = createWebServer({ botToken: config.botToken, source: app });
  web.listen(config.port, () => console.log(`HTTP listening on :${config.port}`));
  const stop = () => {
    web.close();
    void app.bot.stop();
    store.db.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await app.start();
  console.log(`Loaded ${bank.length} questions. Vault: @${config.vaultUsername}`);
}

main().catch((e) => {
  // Never print the config (it holds BOT_TOKEN); the error message alone is enough.
  console.error(e instanceof Error ? (e.stack ?? e.message) : 'startup failed');
  process.exit(1);
});
