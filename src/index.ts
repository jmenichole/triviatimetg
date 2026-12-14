// Copyright (c) 2026 Jamie Vargas. All rights reserved.

import 'dotenv/config';
import { TriviaBot } from './bot';
import { loadConfig } from './config';
import { Store } from './db';
import { loadQuestions } from './questions';

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.vaultUsername) throw new Error('VAULT_USERNAME is required');
  if (config.groupChatId === null) console.warn('GROUP_CHAT_ID is not set: only /chatid, /rules and /help will work until it is.');
  if (config.adminIds.size === 0) console.warn('ADMIN_IDS is empty: nobody can run admin commands.');
  const bank = loadQuestions(config.questionsPath);
  const store = Store.open(config.dbPath);
  const app = new TriviaBot(config, store, bank);
  const stop = () => {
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
  console.error(e);
  process.exit(1);
});
