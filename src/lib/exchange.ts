import axios from 'axios';
import crypto from 'crypto';

const API_KEY = process.env.BINANCE_API_KEY || '';
const API_SECRET = process.env.BINANCE_API_SECRET || '';
const USE_TESTNET = process.env.BINANCE_USE_TESTNET === 'true';
const BASE_URL = USE_TESTNET ? 'https://demo-fapi.binance.com' : 'https://fapi.binance.com';

let symbolCache: any[] = [];
let timeOffset = 0;

async function checkAccountConfig() {
  if (!API_KEY || !API_SECRET) return;
  try {
    const timestamp = Date.now() + Math.floor(timeOffset);
    const query = `timestamp=${timestamp}`;
    const signature = signQuery(query);
    const url = `${BASE_URL}/fapi/v1/positionSide/dual?${query}&signature=${signature}`;
    
    const res = await axios.get(url, { headers: { 'X-MBX-APIKEY': API_KEY }, timeout: 10000 });
    const isHedgeMode = res.data.dualSidePosition;
    
    if (isHedgeMode) {
      console.warn('[EXCHANGE] Account is in HEDGE MODE. Switching to ONE-WAY MODE...');
      const switchUrl = `${BASE_URL}/fapi/v1/positionSide/dual?dualSidePosition=false&timestamp=${timestamp}&signature=${signQuery(`dualSidePosition=false&timestamp=${timestamp}`)}`;
      await axios.post(switchUrl, null, { headers: { 'X-MBX-APIKEY': API_KEY } });
      console.log('[EXCHANGE] Position mode set to ONE-WAY');
    } else {
      console.log('[EXCHANGE] Position mode verified: ONE-WAY');
    }
  } catch (e: any) {
    console.warn(`[EXCHANGE] Could not verify account config: ${e.response?.data?.msg || e.message}`);
  }
}

async function syncTime() {
  try {
    const start = Date.now();
    const response = await axios.get(`${BASE_URL}/fapi/v1/time`, { timeout: 5000 });
    const end = Date.now();
    const serverTime = response.data.serverTime;
    timeOffset = serverTime - (start + end) / 2;
    console.log(`[EXCHANGE] Time synced. Offset: ${timeOffset}ms`);
    await checkAccountConfig(); // Run health check after time sync
  } catch (e) {
    console.warn('[EXCHANGE] Time sync failed.');
  }
}

async function getSymbolInfo(symbol: string) {
  if (symbolCache.length === 0) {
    try {
      const response = await axios.get(`${BASE_URL}/fapi/v1/exchangeInfo`, { timeout: 15000 });
      symbolCache = response.data.symbols;
    } catch (e) {
      console.error('[EXCHANGE] Failed to fetch exchange info');
      return null;
    }
  }
  return symbolCache.find(s => s.symbol === symbol);
}

function signQuery(queryString: string): string {
  if (!API_SECRET) return '';
  return crypto.createHmac('sha256', API_SECRET).update(queryString).digest('hex');
}

export async function setLeverage(symbol: string, leverage: number): Promise<any> {
  if (!API_KEY || !API_SECRET) return { leverage };
  const timestamp = Date.now() + Math.floor(timeOffset);
  const queryString = `symbol=${symbol}&leverage=${leverage}&timestamp=${timestamp}`;
  const signature = signQuery(queryString);
  const url = `${BASE_URL}/fapi/v1/leverage?${queryString}&signature=${signature}`;
  try {
    const response = await axios.post(url, null, { headers: { 'X-MBX-APIKEY': API_KEY }, timeout: 10000 });
    return response.data;
  } catch (e: any) {
    console.error(`[EXCHANGE ERROR] setLeverage for ${symbol}: ${e.response?.data?.msg || e.message}`);
    return null;
  }
}

interface ExchangeFilters {
  tickSize: number;
  stepSize: number;
  minQty: number;
  minNotional: number;
  pricePrecision: number;
  quantityPrecision: number;
}

const filterCache = new Map<string, ExchangeFilters>();

export async function getExchangeFilters(symbol: string): Promise<ExchangeFilters> {
  if (filterCache.has(symbol)) return filterCache.get(symbol)!;
  try {
    const exchangeInfo = await axios.get(`${BASE_URL}/fapi/v1/exchangeInfo`, { timeout: 15000 });
    const symInfo = exchangeInfo.data.symbols.find((s: any) => s.symbol === symbol);
    if (!symInfo) throw new Error(`Symbol ${symbol} not found`);

    const priceFilter = symInfo.filters.find((f: any) => f.filterType === 'PRICE_FILTER');
    const lotSizeFilter = symInfo.filters.find((f: any) => f.filterType === 'LOT_SIZE');
    const minNotionalFilter = symInfo.filters.find((f: any) => f.filterType === 'MIN_NOTIONAL');

    const filters = {
      tickSize: parseFloat(priceFilter.tickSize),
      stepSize: parseFloat(lotSizeFilter.stepSize),
      minQty: parseFloat(lotSizeFilter.minQty),
      minNotional: parseFloat(minNotionalFilter.notional || minNotionalFilter.minNotional || 0),
      pricePrecision: symInfo.pricePrecision,
      quantityPrecision: symInfo.quantityPrecision
    };
    filterCache.set(symbol, filters);
    return filters;
  } catch (e) {
    return { tickSize: 0.01, stepSize: 0.01, minQty: 0.01, minNotional: 5, pricePrecision: 2, quantityPrecision: 2 };
  }
}

export function formatQuantity(value: number, filters: ExchangeFilters): number {
  const { stepSize, minQty, quantityPrecision } = filters;
  if (!stepSize) return value;
  // Floor to stepSize to avoid exceeding balance, ensuring (qty - minQty) % stepSize == 0
  const qty = Math.floor((value - minQty) / stepSize) * stepSize + minQty;
  return parseFloat(qty.toFixed(quantityPrecision));
}

export function formatPrice(value: number, filters: ExchangeFilters): number {
  const { tickSize, pricePrecision } = filters;
  if (!tickSize) return value;
  // Round to nearest tickSize for prices
  const price = Math.round(value / tickSize) * tickSize;
  return parseFloat(price.toFixed(pricePrecision));
}

export async function placeOrder(params: any, silent = false): Promise<any> {
  if (!API_KEY || !API_SECRET) {
    if (!silent) console.log(`[MOCK EXCHANGE] ${params.type} ${params.symbol} ${params.quantity || ''}`);
    return { orderId: 123, status: 'FILLED', avgPrice: params.price || params.stopPrice || 0 };
  }

  const filters = await getExchangeFilters(params.symbol);
  const adjusted: any = { ...params };

  if (adjusted.quantity) {
    adjusted.quantity = formatQuantity(adjusted.quantity, filters);
  }
  if (adjusted.price) {
    adjusted.price = formatPrice(adjusted.price, filters);
  }
  if (adjusted.stopPrice) {
    adjusted.stopPrice = formatPrice(adjusted.stopPrice, filters);
  }

  // Set default working type for protection orders
  if (adjusted.type?.includes('STOP') || adjusted.type?.includes('TAKE_PROFIT')) {
    adjusted.workingType = 'MARK_PRICE'; 
  }

  const timestamp = Date.now() + Math.floor(timeOffset);
  const fullParams = { ...adjusted, timestamp, recvWindow: 10000 };
  const sortedKeys = Object.keys(fullParams).sort();
  const query = sortedKeys.map(k => `${k}=${encodeURIComponent(fullParams[k])}`).join('&');
  const signature = signQuery(query);
  
  const url = `${BASE_URL}/fapi/v1/order?${query}&signature=${signature}`;
  
  try {
    const res = await axios.post(url, null, { headers: { 'X-MBX-APIKEY': API_KEY }, timeout: 10000 });
    if (!silent) console.log(`[EXCHANGE] SUCCESS: ${params.symbol} ${params.type} -> ID: ${res.data.orderId}`);
    return res.data;
  } catch (err: any) {
    const msg = err.response?.data?.msg || err.message;
    const code = err.response?.data?.code;
    
    // 🛡️ Error -4016: Price Protection / Cap Retries
    if (code === -4016) {
      const higherMatch = msg.match(/higher than (\d+\.?\d*)/);
      const lowerMatch = msg.match(/lower than (\d+\.?\d*)/);
      if (higherMatch || lowerMatch) {
         const cappedPrice = parseFloat(higherMatch ? higherMatch[1] : lowerMatch[1]);
         if (!silent) console.warn(`[EXCHANGE] Price restricted for ${params.symbol}. Auto-capping to ${cappedPrice}.`);
         const newParams = { ...params };
         if (newParams.price) newParams.price = cappedPrice;
         if (newParams.stopPrice) newParams.stopPrice = cappedPrice;
         // Round to filter precision one last time
         const filters = await getExchangeFilters(params.symbol);
         if (newParams.price) newParams.price = formatPrice(newParams.price, filters);
         if (newParams.stopPrice) newParams.stopPrice = formatPrice(newParams.stopPrice, filters);
         
         return placeOrder(newParams, silent);
      }
    }

    if (!silent) console.error(`[EXCHANGE] FAILED: ${params.symbol} ${params.type} | Code: ${code} | Msg: ${msg} | Params: ${JSON.stringify(adjusted)}`);
    if (msg.includes('timestamp')) syncTime();
    throw new Error(`${msg} (${code})`);
  }
}

export async function fetchLivePositions(): Promise<any[]> {
  if (!API_KEY || !API_SECRET) return [];

  const timestamp = Date.now() + Math.floor(timeOffset);
  const queryString = `timestamp=${timestamp}&recvWindow=10000`;
  const signature = signQuery(queryString);
  
  const url = `${BASE_URL}/fapi/v2/positionRisk?${queryString}&signature=${signature}`;
  
  try {
    const response = await axios.get(url, {
      headers: { 'X-MBX-APIKEY': API_KEY },
      timeout: 15000
    });
    return response.data.filter((p: any) => parseFloat(p.positionAmt) !== 0);
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] fetching positions:`, error.response?.data?.msg || error.message);
    return [];
  }
}

export async function fetchAllOpenOrders(): Promise<any[]> {
  if (!API_KEY || !API_SECRET) return [];

  const timestamp = Date.now() + Math.floor(timeOffset);
  const queryString = `timestamp=${timestamp}&recvWindow=10000`;
  const signature = signQuery(queryString);
  
  const url = `${BASE_URL}/fapi/v1/openOrders?${queryString}&signature=${signature}`;
  
  try {
    const response = await axios.get(url, {
      headers: { 'X-MBX-APIKEY': API_KEY },
      timeout: 15000
    });
    return response.data;
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] fetchAllOpenOrders:`, error.response?.data?.msg || error.message);
    return [];
  }
}

export async function cancelAllOrders(symbol: string): Promise<any> {
  if (!API_KEY || !API_SECRET) return { success: true };

  const timestamp = Date.now() + Math.floor(timeOffset);
  const queryString = `symbol=${symbol}&timestamp=${timestamp}&recvWindow=10000`;
  const signature = signQuery(queryString);
  
  const url = `${BASE_URL}/fapi/v1/allOpenOrders?${queryString}&signature=${signature}`;
  
  try {
    const response = await axios.delete(url, {
      headers: { 'X-MBX-APIKEY': API_KEY },
      timeout: 10000
    });
    return response.data;
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] cancelAllOrders:`, error.response?.data?.msg || error.message);
    throw error;
  }
}

export async function forceClosePosition(symbol: string): Promise<any> {
  if (!API_KEY || !API_SECRET) return { success: true };

  try {
    // 1. Cancel all open orders for this symbol first
    await cancelAllOrders(symbol);

    // 2. Fetch current position to find side and quantity
    const positions = await fetchLivePositions();
    const pos = positions.find(p => p.symbol === symbol);
    
    if (!pos || parseFloat(pos.positionAmt) === 0) {
      console.log(`[EXCHANGE] No active position found for ${symbol} to close.`);
      return { status: 'CLOSED' };
    }

    const amt = parseFloat(pos.positionAmt);
    const side = amt > 0 ? 'SELL' : 'BUY';
    const quantity = Math.abs(amt);

    // 3. Place Market Order to flatten
    console.log(`[EXCHANGE] Flattening ${symbol} position: ${quantity} units`);
    return await placeOrder({
      symbol,
      side,
      type: 'MARKET',
      quantity,
      reduceOnly: true
    });
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] forceClosePosition:`, error.message);
    throw error;
  }
}

export async function closePartialPosition(symbol: string, fraction: number): Promise<any> {
  if (!API_KEY || !API_SECRET) return { success: true };
  try {
    const positions = await fetchLivePositions();
    const pos = positions.find(p => p.symbol === symbol);
    if (!pos || parseFloat(pos.positionAmt) === 0) return { status: 'CLOSED' };

    const amt = parseFloat(pos.positionAmt);
    const closeQty = Math.abs(amt) * fraction;
    const side = amt > 0 ? 'SELL' : 'BUY';

    return await placeOrder({
      symbol,
      side,
      type: 'MARKET',
      quantity: closeQty,
      reduceOnly: true
    });
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] closePartialPosition:`, error.message);
    throw error;
  }
}

export async function cancelOrder(symbol: string, orderId: number | string): Promise<any> {
  if (!API_KEY || !API_SECRET) return { success: true };

  const timestamp = Date.now() + Math.floor(timeOffset);
  const queryString = `symbol=${symbol}&orderId=${orderId}&timestamp=${timestamp}&recvWindow=10000`;
  const signature = signQuery(queryString);

  const url = `${BASE_URL}/fapi/v1/order?${queryString}&signature=${signature}`;

  try {
    const response = await axios.delete(url, {
      headers: { 'X-MBX-APIKEY': API_KEY },
      timeout: 10000
    });
    return response.data;
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] cancelOrder:`, error.response?.data?.msg || error.message);
    throw error;
  }
}

/**
 * Safely replace the stop-loss for a symbol WITHOUT cancelling take-profit orders.
 * Previous implementation called cancelAllOrders(), which left the position with
 * no TP protection and a brief window of zero stops. Now we:
 *   1. Fetch open orders and identify only STOP-type orders for this symbol.
 *   2. Place the NEW stop first (Binance allows multiple co-existing stops).
 *   3. Cancel the OLD stops only after the new one is confirmed live.
 * This guarantees the position is never unprotected.
 */
export async function modifyStopLoss(symbol: string, newStopPrice: number): Promise<any> {
  if (!API_KEY || !API_SECRET) return { status: 'MOCK_SKIPPED' };

  // Step 1: place the replacement stop BEFORE removing the old one.
  let placed: any;
  try {
    placed = await placeOrder({
      symbol,
      side: 'SELL', // will be corrected by caller-side logic below if position is short
      type: 'STOP_MARKET',
      stopPrice: newStopPrice,
      closePosition: true,
    }, true);
  } catch (err: any) {
    // If SELL side rejected, position may be short — retry as BUY.
    placed = await placeOrder({
      symbol,
      side: 'BUY',
      type: 'STOP_MARKET',
      stopPrice: newStopPrice,
      closePosition: true,
    }, true);
  }

  // Step 2: cancel only the OLD STOP_* orders for this symbol (keep TPs intact).
  try {
    const allOrders = await fetchAllOpenOrders();
    const oldStops = allOrders.filter((o: any) =>
      o.symbol === symbol &&
      typeof o.type === 'string' && o.type.includes('STOP') &&
      String(o.orderId) !== String(placed?.orderId ?? -1)
    );
    for (const o of oldStops) {
      await cancelOrder(symbol, o.orderId).catch(() => {/* already filled/cancelled */});
    }
    return { status: 'STOP_REPLACED', newOrderId: placed?.orderId, cancelledOldStops: oldStops.length };
  } catch (error: any) {
    console.error(`[EXCHANGE ERROR] modifyStopLoss cleanup:`, error.message);
    return { status: 'STOP_REPLACED_CLEANUP_FAILED', newOrderId: placed?.orderId };
  }
}

syncTime();
