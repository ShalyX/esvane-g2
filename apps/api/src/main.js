import { loadConfig } from './config.js';
import { derivePairingPepper, SecretVault } from './crypto.js';
import { openDatabase } from './db.js';
import { SpotGuardStore } from './store.js';
import { BinanceSpotTestnetClient } from './binance.js';
import { createApiServer } from './server.js';
import { Auth0Authenticator } from './auth0.js';

const config = loadConfig();
const vault = new SecretVault(config.encryptionKey);
const db = openDatabase(config.databasePath);
const store = new SpotGuardStore({
  db,
  vault,
  pairingPepper: derivePairingPepper(config.encryptionKey),
});
const binance = new BinanceSpotTestnetClient();
const authenticator = config.auth0Enabled
  ? new Auth0Authenticator({ issuerBaseUrl: config.auth0IssuerBaseUrl, audience: config.auth0Audience })
  : null;
const server = createApiServer({ config, store, binance, authenticator });

server.listen(config.port, config.host, async () => {
  process.stdout.write('[spot-guard] API listening on ' + config.host + ':' + config.port + ' (Spot Testnet only)\n');
  try {
    const telegram = await server.telegramService.start();
    process.stdout.write('[spot-guard] Telegram adapters: Bot API=' + telegram.bot.status +
      ', MTProto=' + telegram.mtproto.status + '\n');
  } catch {
    process.stdout.write('[spot-guard] Telegram adapters unavailable; core API remains active.\n');
  }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await server.telegramService.stop();
  server.close(() => {
    db.close();
    vault.destroy();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
