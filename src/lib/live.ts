import { setLeverage, placeOrder, getExchangeFilters, cancelAllOrders } from './exchange';
import { TRADING_CONFIG } from '../config/trading';
import { Signal } from '../types';

const RESTRICTED_SYMBOLS = new Set<string>();

export async function executeLiveTrade(signal: Signal): Promise<Signal> {
  console.log(`[LIVE EXECUTION] Start: ${signal.type} on ${signal.symbol}`);
  
  try {
    const filters = await getExchangeFilters(signal.symbol);
    
    // 1. Prepare Exchange State
    const leverage = signal.leverage || TRADING_CONFIG.leverage;
    await setLeverage(signal.symbol, leverage);

    // 2. Calculate Position Size
    const scale = signal.positionSize !== undefined ? signal.positionSize : 1.0;
    const notional = (TRADING_CONFIG.marginPerTrade * leverage) * scale;
    console.log(`[LIVE] Scaling position size: ${scale.toFixed(2)}x (Final Notional: ${notional.toFixed(2)})`);
    let quantity = parseFloat((notional / signal.price).toFixed(6)); 
    if (quantity < filters.minQty) quantity = filters.minQty;
    
    // 🛡️ MIN NOTIONAL CHECK
    const currentNotional = quantity * signal.price;
    if (currentNotional < filters.minNotional) {
      console.log(`[LIVE] Notional ${currentNotional} below min ${filters.minNotional}. Adjusting...`);
      quantity = parseFloat((filters.minNotional / signal.price * 1.05).toFixed(6)); // 5% buffer
      // Round again to filter precision
      const { formatQuantity } = await import('./exchange');
      quantity = formatQuantity(quantity, filters);
    }

    const side = signal.type === 'LONG' ? 'BUY' : 'SELL';
    
    // 3. Market Entry
    const entryOrder = await placeOrder({
      symbol: signal.symbol,
      side: side,
      type: 'MARKET',
      quantity: quantity
    });
    
    // ⏳ WAIT for position synchronization on Exchange before placing SL/TP
    await new Promise(r => setTimeout(r, 2000));
    
    let entryPrice = signal.price;
    if (entryOrder.avgPrice && parseFloat(entryOrder.avgPrice) > 0) {
      entryPrice = parseFloat(entryOrder.avgPrice);
    } else if (entryOrder.price && parseFloat(entryOrder.price) > 0) {
      entryPrice = parseFloat(entryOrder.price);
    }
    const slippage = ((Math.abs(entryPrice - signal.price)) / signal.price) * 100;

    const liveSignal: Signal = {
      ...signal,
      id: `${signal.id}-live`,
      mode: 'LIVE',
      live_entry_price: entryPrice,
      slippage: slippage,
      executionAudit: {
        entryPrice: signal.price,
        avgPrice: entryPrice,
        slippage: slippage,
        executionTime: Date.now() - signal.timestamp,
        orderStatus: entryOrder.status || 'FILLED'
      },
      lifecycle: { status: 'OPEN' }
    };

    // 4. Protection Orders (SL / TP)
    await ensureProtectionOrders(liveSignal, quantity);
    liveSignal.orders_synced = true;

    return liveSignal;
  } catch (err: any) {
    const errorMsg = err.response?.data?.msg || err.message;
    console.error(`[LIVE EXECUTION FAIL] ${signal.symbol}: ${errorMsg}`);
    return {
      ...signal,
      id: `${signal.id}-live-failed`,
      mode: 'LIVE',
      lifecycle: { status: 'CLOSED' },
      outcome: 'MANUAL',
      closed_at: Date.now(),
      error: errorMsg
    };
  }
}

/**
 * Ensures that SL and TP orders are placed on the exchange.
 * Can be called during initial execution or recovery.
 */
export async function ensureProtectionOrders(signal: Signal, quantity: number) {
  if (!signal.risk || signal.mode !== 'LIVE') return;
  
  // Guard: Never try to place orders with 0 or negative prices
  if (signal.risk.stop_loss <= 0 || signal.risk.tp3 <= 0) {
    console.warn(`[PROTECTION] Skipping invalid risk levels for ${signal.symbol}: SL=${signal.risk.stop_loss}, TP3=${signal.risk.tp3}`);
    return;
  }

  // 0. Clean slate on exchange for this symbol
  try {
     await cancelAllOrders(signal.symbol);
  } catch (e) {
     console.warn(`[PROTECTION] Could not clear existing orders for ${signal.symbol}`);
  }

  const oppositeSide = signal.type === 'LONG' ? 'SELL' : 'BUY';
  const isRestricted = RESTRICTED_SYMBOLS.has(signal.symbol);

  // 1. Place Stop Loss with Algo Fallback
  try {
    console.log(`[PROTECTION] Ensuring SL for ${signal.symbol} at ${signal.risk.stop_loss} (Restricted: ${isRestricted})`);
    
    if (isRestricted) {
      console.warn(`[PROTECTION] Symbol ${signal.symbol} is known to be restricted. Using internal monitor SL.`);
      if (signal.executionAudit) signal.executionAudit.sl_error = "Exchange restricted Algos. Using internal monitor SL.";
    } else {
      try {
        await placeOrder({
          symbol: signal.symbol,
          side: oppositeSide,
          type: 'STOP_MARKET',
          stopPrice: signal.risk.stop_loss,
          closePosition: true
        }, true); // Silent probe
      } catch (primaryErr: any) {
        if (primaryErr.message.includes('-4120') || primaryErr.message.toLowerCase().includes('algo order api')) {
          RESTRICTED_SYMBOLS.add(signal.symbol);
          console.log(`[PROTECTION] STOP_MARKET restricted for ${signal.symbol}. Trying STOP (Limit)...`);
          try {
            await placeOrder({
              symbol: signal.symbol,
              side: oppositeSide,
              type: 'STOP',
              stopPrice: signal.risk.stop_loss,
              price: signal.risk.stop_loss,
              quantity: quantity,
              reduceOnly: true
            }, true); // Silent probe
          } catch (secondaryErr: any) {
            console.warn(`[PROTECTION] Exchange-side SL UNAVAILABLE for ${signal.symbol}. Falling back to internal engine monitor.`);
            if (signal.executionAudit) signal.executionAudit.sl_error = "Exchange restricted Algos. Using internal monitor SL.";
          }
        } else {
          throw primaryErr;
        }
      }
    }
    console.log(`[PROTECTION] SL policy set for ${signal.symbol}`);
  } catch (err: any) {
    console.error(`[PROTECTION ERROR] SL Sequence for ${signal.symbol}: ${err.message}`);
  }

  // 2. Place Take Profits with Algo Fallback (Fragmented)
  try {
    const filters = await getExchangeFilters(signal.symbol);
    const q1 = Number((quantity * 0.4).toFixed(6));
    const q2 = Number((quantity * 0.3).toFixed(6));
    const q3 = Number((quantity - q1 - q2).toFixed(6));

    const tps = [
      { price: signal.risk.tp1, qty: q1 },
      { price: signal.risk.tp2, qty: q2 },
      { price: signal.risk.tp3, qty: q3 }
    ].filter(t => t.qty >= filters.minQty && t.price > 0);

    const finalOrders = tps.length > 0 ? tps : [{ price: signal.risk.tp3, qty: quantity }];

    for (let i = 0; i < finalOrders.length; i++) {
      const tp = finalOrders[i];
      if (tp.price <= 0) continue;

      try {
        if (isRestricted) {
           // Skip probing for known restricted symbols
           await placeOrder({
             symbol: signal.symbol,
             side: oppositeSide,
             type: 'LIMIT',
             price: tp.price,
             quantity: tp.qty,
             reduceOnly: true,
             timeInForce: 'GTC'
           });
        } else {
          try {
            // Attempt 1: Take Profit Market (Algo)
            await placeOrder({
              symbol: signal.symbol,
              side: oppositeSide,
              type: 'TAKE_PROFIT_MARKET',
              stopPrice: tp.price,
              quantity: tp.qty,
              reduceOnly: true
            }, true); // Silent
          } catch (primaryErr: any) {
            if (primaryErr.message.includes('-4120') || primaryErr.message.toLowerCase().includes('algo order api')) {
              RESTRICTED_SYMBOLS.add(signal.symbol);
              console.log(`[PROTECTION] TP_MARKET restricted for ${signal.symbol}. Trying TAKE_PROFIT (Limit)...`);
              try {
                // Attempt 2: Take Profit Limit (Algo)
                await placeOrder({
                  symbol: signal.symbol,
                  side: oppositeSide,
                  type: 'TAKE_PROFIT',
                  stopPrice: tp.price,
                  price: tp.price,
                  quantity: tp.qty,
                  reduceOnly: true
                }, true); // Silent
              } catch (secondaryErr: any) {
                console.log(`[PROTECTION] TAKE_PROFIT restricted for ${signal.symbol}. Falling back to standard LIMIT order.`);
                // Attempt 3: Standard Limit (Non-Algo)
                await placeOrder({
                  symbol: signal.symbol,
                  side: oppositeSide,
                  type: 'LIMIT',
                  price: tp.price,
                  quantity: tp.qty,
                  reduceOnly: true,
                  timeInForce: 'GTC'
                });
              }
            } else {
              throw primaryErr;
            }
          }
        }
        console.log(`[PROTECTION] TP Step ${i+1} applied for ${signal.symbol} at ${tp.price}`);
      } catch (tpErr: any) {
        console.error(`[PROTECTION ERROR] TP Step ${i+1} total failure for ${signal.symbol}: ${tpErr.message}`);
        if (signal.executionAudit) {
          signal.executionAudit.tp_error = (signal.executionAudit.tp_error || "") + `Step${i+1}: ${tpErr.message}; `;
        }
      }
    }
  } catch (err: any) {
    console.error(`[PROTECTION ERROR] TP Sequence for ${signal.symbol}: ${err.message}`);
  }
}

/**
 * Emergency: Close everything
 */
export async function closeAllLivePositions() {
  const { fetchLivePositions, forceClosePosition } = await import('./exchange');
  const positions = await fetchLivePositions();
  console.log(`[PANIC] Closing ${positions.length} positions...`);
  
  for (const pos of positions) {
    try {
      await forceClosePosition(pos.symbol);
    } catch (e) {
      console.error(`[PANIC] Failed to close ${pos.symbol}`);
    }
  }
  return { closed: positions.length };
}

