import fs from 'node:fs';
import path from 'node:path';
import { Client, Collection, GatewayIntentBits, Partials } from 'discord.js';
import dotenv from 'dotenv';
import { DATABASE_DIR, ROOT_DIR } from './utils/paths.js';
import { loadCommands, loadEvents } from './utils/loader.js';

fs.mkdirSync(DATABASE_DIR, { recursive: true });

const lockFile = path.join(ROOT_DIR, '.bot.lock');
try {
  fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
} catch (error) {
  if (error.code === 'EEXIST') {
    let existingPid = null;
    try {
      existingPid = Number(fs.readFileSync(lockFile, 'utf8').trim());
      process.kill(existingPid, 0);
      console.error(`[FATAL] Valley Services is already running with PID ${existingPid}.`);
      process.exit(1);
    } catch (lockError) {
      if (existingPid && lockError.code !== 'ESRCH') {
        console.error(`[FATAL] Could not verify the running bot process: ${lockError.message}`);
        process.exit(1);
      }
      fs.rmSync(lockFile, { force: true });
      fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
    }
  } else {
    console.error(`[FATAL] Could not create the bot lock: ${error.message}`);
    process.exit(1);
  }
}

const removeLock = () => fs.rmSync(lockFile, { force: true });
process.once('exit', removeLock);
process.once('SIGINT', () => process.exit(0));
process.once('SIGTERM', () => process.exit(0));

dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const token = process.env.BOT_TOKEN?.trim();
if (!token) {
  console.error('[FATAL] BOT_TOKEN is not set. Add it to your .env file and restart.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // privileged
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildExpressions,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // privileged
  ],
  partials: [Partials.Message, Partials.Channel, Partials.GuildMember],
});

client.slashCommands = new Collection();
client.prefixCommands = new Collection();

process.on('unhandledRejection', (reason) => console.error('[UNHANDLED REJECTION]', reason));
process.on('uncaughtException', (error) => console.error('[UNCAUGHT EXCEPTION]', error));

await loadCommands(client);
await loadEvents(client);
try {
  await client.login(token);
} catch (error) {
  console.error('[FATAL] Could not log in - check BOT_TOKEN in your .env:', error.message);
  process.exit(1);
}
