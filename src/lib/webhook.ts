import { Signal } from '../types';

const WEBHOOK_URL = process.env.AUTO_TRADE_WEBHOOK_URL || 'http://localhost:3000/api/webhook/test';

export async function dispatchTradeWebhook(signal: Signal) {
  if (!WEBHOOK_URL) return;

  try {
    const payload = {
      action: signal.type, // 'LONG' or 'SHORT'
      symbol: signal.symbol,
      entry_price: signal.price,
      take_profit: signal.risk.tp1,
      stop_loss: signal.risk.stop_loss,
      reason: signal.reason,
      confidence_score: signal.score,
      timestamp: new Date().toISOString()
    };

    console.log(`[WEBHOOK] Dispatching execution for ${signal.symbol} -> ${WEBHOOK_URL}`);
    
    // In actual production this would use standard fetch and handle retries
    const response = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.WEBHOOK_SECRET || 'dev-secret'}` },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      console.error(`[WEBHOOK] Failed to dispatch. Status: ${response.status}`);
    } else {
      console.log(`[WEBHOOK] Successfully executed ${signal.symbol}`);
    }
  } catch (error) {
    console.error(`[WEBHOOK] Network error dispatching trade:`, error);
  }
}
