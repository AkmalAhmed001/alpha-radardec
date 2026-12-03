const axios = require('axios');

async function testFactors() {
    try {
        const { data } = await axios.get('http://127.0.0.1:3000/api/signals');
        const history = data.history || [];

        console.log(`Analyzing ${history.length} historical trades...\n`);

        function analyzeBucket(name, filterFn) {
            const signals = history.filter(filterFn);
            if (signals.length === 0) {
                console.log(`[${name.padEnd(15)}] No trades found matching criteria.`);
                return;
            }

            let winners = 0;
            let totalPnl = 0;
            signals.forEach(s => {
                const pnl = s.final_pnl || s.pnl || 0;
                totalPnl += pnl;
                if (pnl > 0) winners++;
            });

            const winRate = ((winners / signals.length) * 100).toFixed(2);
            const avgPnl = (totalPnl / signals.length).toFixed(2);

            console.log(`[${name.padEnd(15)}] Trades: ${signals.length.toString().padEnd(3)} | Win Rate: ${winRate.padStart(6)}% | Avg PnL: ${avgPnl.padStart(6)}% | Total PnL: ${totalPnl.toFixed(2)}`);
        }

        console.log("=== SINGLE FACTOR PERFORMANCE ===");
        
        // --- SHORT SIGNALS FACTOR ISOLATION ---
        // Overbought RSI
        analyzeBucket("RSI >= 70", s => s.type === 'SHORT' && s.indicators && s.indicators.rsi >= 70);
        analyzeBucket("RSI < 70 (Shorts)", s => s.type === 'SHORT' && s.indicators && s.indicators.rsi < 70);

        // Bollinger Bands edge
        analyzeBucket("BB >= 0.90", s => s.type === 'SHORT' && s.indicators && s.indicators.bb_pos >= 0.90);
        analyzeBucket("BB < 0.90 (Shorts)", s => s.type === 'SHORT' && s.indicators && s.indicators.bb_pos < 0.90);

        // Volume Spikes
        analyzeBucket("Vol Mult >= 2.5", s => s.indicators && s.indicators.vol_mult >= 2.5);
        analyzeBucket("Vol Mult >= 3.5", s => s.indicators && s.indicators.vol_mult >= 3.5);
        
        // VCI (if present, mostly low historically)
        analyzeBucket("VCI > 5.0", s => s.vci !== undefined && s.vci > 5.0);
        analyzeBucket("VCI 2.5-5.0", s => s.vci !== undefined && s.vci > 2.5 && s.vci <= 5.0);
        analyzeBucket("VCI < 2.5", s => s.vci !== undefined && s.vci <= 2.5);
        analyzeBucket("VCI === 0 or undefined", s => !s.vci || s.vci === 0);

        // Trap Confirmation
        analyzeBucket("Trap Confirmed", s => s.trap_confirmed === true);
        analyzeBucket("No Trap", s => s.trap_confirmed !== true);

        // Price-Volume Correlation (directional soundness)
        analyzeBucket("Price-Vol Corr < -0.3 (Shorts)", s => s.type === 'SHORT' && s.indicators && s.indicators.price_vol_corr !== undefined && s.indicators.price_vol_corr < -0.3);
        analyzeBucket("Price-Vol Corr > 0.3 (Longs)", s => s.type === 'LONG' && s.indicators && s.indicators.price_vol_corr !== undefined && s.indicators.price_vol_corr > 0.3);

    } catch (e) {
        console.error("Failed to execute factor test:", e);
    }
}

testFactors();
