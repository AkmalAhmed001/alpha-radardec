const axios = require('axios');

async function run() {
  try {
    console.log("Fetching top volume coins...");
    const { data: tickers } = await axios.get('https://fapi.binance.com/fapi/v1/ticker/24hr');
    const topSymbols = tickers.sort((a,b) => b.quoteVolume - a.quoteVolume).slice(0, 150).map(t => t.symbol);

    console.log("Fetching historical 1d data for last 3 days...");
    
    // We want Day 1 (3 days ago), Day 2 (2 days ago), Day 3 (yesterday/today)
    const dailyData = {
        0: [], // Today/Recent (last closed or current candle)
        1: [], // 1 day ago
        2: [], // 2 days ago
    };

    for (let i = 0; i < topSymbols.length; i += 20) {
        const chunk = topSymbols.slice(i, i + 20);
        await Promise.all(chunk.map(async (sym) => {
            try {
                const { data: klines } = await axios.get('https://fapi.binance.com/fapi/v1/klines', {
                    params: { symbol: sym, interval: '1d', limit: 3 }
                });
                
                if (klines.length >= 3) {
                    // klines[0] = 3 days ago / oldest
                    // klines[1] = 2 days ago
                    // klines[2] = 1 day ago / current

                    for(let d=0; d<3; d++) {
                        // To map intuitively: 
                        // d=0 in the array is 2 days ago.
                        // d=1 is yesterday.
                        // d=2 is today.
                        const k = klines[d];
                        const dateStr = new Date(k[0]).toDateString();
                        const open = parseFloat(k[1]);
                        const close = parseFloat(k[4]);
                        const change = ((close - open)/open)*100;
                        
                        const dayIndex = 2 - d; // 2=oldest, 0=newest
                        dailyData[dayIndex].push({
                            symbol: sym,
                            date: dateStr,
                            change: change
                        });
                    }
                }
            } catch(e) {}
        }));
        await new Promise(r => setTimeout(r, 200));
    }

    // Now format and print
    for (let d = 2; d >=0; d--) {
        const dayLabel = d === 0 ? "TODAY (Last 24h Window)" : d === 1 ? "YESTERDAY (Previous 24h)" : "2 DAYS AGO";
        
        const dayItems = dailyData[d];
        if(!dayItems || dayItems.length === 0) continue;
        
        const dateStr = dayItems[0].date;
        dayItems.sort((a,b) => b.change - a.change);
        
        const gainers = dayItems.slice(0, 5);
        const losers = dayItems.slice(-5).reverse();

        console.log(`\n================================`);
        console.log(` 📅 ${dayLabel} | ${dateStr} `);
        console.log(`================================`);
        
        console.log("🚀 TOP 5 GAINERS:");
        gainers.forEach((g, i) => console.log(`   ${i+1}. ${g.symbol.padEnd(12)} +${g.change.toFixed(2)}%`));
        
        console.log("\n🩸 TOP 5 LOSERS:");
        losers.forEach((l, i) => console.log(`   ${i+1}. ${l.symbol.padEnd(12)} ${l.change.toFixed(2)}%`));
    }

  } catch (e) {
    console.error(e);
  }
}

run();
