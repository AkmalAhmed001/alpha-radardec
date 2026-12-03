import { getDb } from './src/lib/db';

async function dump() {
  const db = await getDb();
  const signals = await db.all('SELECT * FROM signals ORDER BY timestamp DESC LIMIT 15');
  console.log(JSON.stringify(signals, null, 2));
  process.exit(0);
}

dump().catch(e => {
  console.error(e);
  process.exit(1);
});
