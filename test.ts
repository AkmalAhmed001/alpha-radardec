import axios from 'axios';
import { getDb } from './src/lib/db';

async function test() {
  console.log("=== SYSTEM DIAGNOSTIC RUN ===");
  
  // 1. Query SQLite database
  try {
    const db = await getDb();
    
    const watchlist = await db.all('SELECT * FROM watchlist');
    console.log(`\n[DB] Watchlist size: ${watchlist.length}`);
    if (watchlist.length > 0) {
      console.log("[DB] Watchlist entries:", watchlist.slice(0, 10));
    }

    const activeSignals = await db.all('SELECT * FROM active_signals');
    console.log(`[DB] Active signals: ${activeSignals.length}`);
    if (activeSignals.length > 0) {
      console.log("[DB] Active signals sample:", activeSignals.slice(0, 5));
    }

    const completedSignals = await db.all('SELECT * FROM signals ORDER BY timestamp DESC LIMIT 10');
    console.log(`[DB] Historical (Completed) signals in DB: ${completedSignals.length}`);
    if (completedSignals.length > 0) {
      console.log("[DB] History sample:", completedSignals);
    }
  } catch (dbErr: any) {
    console.error("[DB DIAGNOSTIC ERROR]", dbErr.message);
  }

  // 2. Query Local Server APIs
  try {
    console.log("\n[API] Querying localhost:3000 endpoints...");
    
    const statusRes = await axios.get('http://127.0.0.1:3000/api/status', { timeout: 3000 });
    console.log("[API] Status: SUCCESS");
    console.log(JSON.stringify(statusRes.data, null, 2));

    const watchlistRes = await axios.get('http://127.0.0.1:3000/api/watchlist', { timeout: 3000 });
    console.log("[API] Watchlist:", watchlistRes.data);

    const signalsRes = await axios.get('http://127.0.0.1:3000/api/signals', { timeout: 3000 });
    console.log(`[API] Signals: ${signalsRes.data?.signals?.length || 0} active, ${signalsRes.data?.history?.length || 0} historical`);

    const analyticsRes = await axios.get('http://127.0.0.1:3000/api/analytics', { timeout: 3000 });
    console.log("[API] Analytics:", JSON.stringify(analyticsRes.data, null, 2));
    
  } catch (apiErr: any) {
    console.warn("[API DIAGNOSTIC WARNING] Could not reach running server on port 3000:", apiErr.message);
  }
}

test();
