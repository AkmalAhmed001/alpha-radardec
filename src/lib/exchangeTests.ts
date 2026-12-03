
import { fetchTickers, fetchExchangeInfo } from './binance';
import { fetchLivePositions, fetchAllOpenOrders } from './exchange';

export async function runExchangeDiagnostics() {
  const results: any = {
    timestamp: Date.now(),
    checks: []
  };

  // 1. Connectivity Check
  try {
    const tickers = await fetchTickers();
    results.checks.push({ name: 'Binance Connectivity', status: tickers.length > 0 ? 'PASS' : 'FAIL', message: `Found ${tickers.length} tickers` });
  } catch (e: any) {
    results.checks.push({ name: 'Binance Connectivity', status: 'FAIL', message: e.message });
  }

  // 2. Exchange Info Check
  try {
    const info = await fetchExchangeInfo();
    results.checks.push({ name: 'Exchange Info', status: info.length > 300 ? 'PASS' : 'FAIL', message: `Symbols found: ${info.length}` });
  } catch (e: any) {
    results.checks.push({ name: 'Exchange Info', status: 'FAIL', message: e.message });
  }

  // 3. API Key / Signature Check
  try {
    await fetchLivePositions();
    results.checks.push({ name: 'API Key Authed (Positions)', status: 'PASS' });
  } catch (e: any) {
    results.checks.push({ name: 'API Key Authed (Positions)', status: 'FAIL', message: e.message });
  }

  try {
    await fetchAllOpenOrders();
    results.checks.push({ name: 'API Key Authed (Orders)', status: 'PASS' });
  } catch (e: any) {
    results.checks.push({ name: 'API Key Authed (Orders)', status: 'FAIL', message: e.message });
  }

  results.allPassed = results.checks.every((c: any) => c.status === 'PASS');
  return results;
}
