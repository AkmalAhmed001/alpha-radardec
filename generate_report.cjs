const axios = require('axios');

async function run() {
  try {
    console.log("Fetching top volume coins...");
    const { data: tickers } = await axios.get('https://fapi.binance.com/fapi/v1/ticker/24hr');
    const topSymbols = tickers.sort((a,b) => b.quoteVolume - a.quoteVolume).slice(0, 150).map(t => t.symbol);

    console.log("Evaluating 15-day performance...");
    const stats = [];
    for (let i=0; i<topSymbols.length; i+=15) {
        const chunk = topSymbols.slice(i, i+15);
        await Promise.all(chunk.map(async (sym) => {
            try {
                const { data: klines } = await axios.get('https://fapi.binance.com/fapi/v1/klines', {
                    params: { symbol: sym, interval: '1d', limit: 15 }
                });
                if (klines.length >= 15) {
                    const openPrice = parseFloat(klines[0][1]);
                    const closePrice = parseFloat(klines[klines.length-1][4]);
                    const change = ((closePrice - openPrice)/openPrice)*100;
                    stats.push({ symbol: sym, change, currentPrice: closePrice });
                }
            } catch(e) {}
        }));
        await new Promise(r => setTimeout(r, 200));
    }

    stats.sort((a,b) => b.change - a.change);
    const gainers = stats.slice(0, 5);
    const losers = stats.slice(-5).reverse();

    console.log("\n==================================");
    console.log("   TOP 5 GAINERS (15-Day)   ");
    console.log("==================================");
    for (const g of gainers) {
         console.log(`\n🚀 ${g.symbol}: +${g.change.toFixed(2)}% (Current: $${g.currentPrice})`);
         await print4hRates(g.symbol);
    }

    console.log("\n==================================");
    console.log("   TOP 5 LOSERS (15-Day)    ");
    console.log("==================================");
    for (const l of losers) {
         console.log(`\n🩸 ${l.symbol}: ${l.change.toFixed(2)}% (Current: $${l.currentPrice})`);
         await print4hRates(l.symbol);
    }

  } catch (e) {
    console.error(e);
  }
}

async function print4hRates(symbol) {
    // 3 days = 72 hours = 18 candles of 4h
    const { data: klines } = await axios.get('https://fapi.binance.com/fapi/v1/klines', {
        params: { symbol, interval: '4h', limit: 18 }
    });
    
    let rates = klines.map(k => ({
        time: new Date(k[0]).toUTCString(),
        close: parseFloat(k[4]),
        high: parseFloat(k[2])
    }));

    // Sort from highest price to lowest price
    rates.sort((a,b) => b.high - a.high);

    console.log(`   [Last 3 Days | 4H Candles | Sorted by Highest Rate]`);
    rates.forEach((r, idx) => {
        console.log(`     ${(idx+1).toString().padStart(2, ' ')}. $${r.high.toString().padEnd(8, ' ')} (Close: $${r.close.toString().padEnd(8, ' ')}) | Time: ${r.time}`);
    });
}

run();
