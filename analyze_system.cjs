const axios = require('axios');

async function analyze() {
    try {
        const [analyticsRes, signalsRes, statusRes] = await Promise.all([
            axios.get('http://127.0.0.1:3000/api/analytics'),
            axios.get('http://127.0.0.1:3000/api/signals'),
            axios.get('http://127.0.0.1:3000/api/status')
        ]);

        const analytics = analyticsRes.data;
        const history = signalsRes.data.history || [];
        const active = signalsRes.data.signals || [];
        const status = statusRes.data;
        
        let totalPnl = 0;
        let winners = 0;
        let losers = 0;
        let totalTrades = history.length;
        
        let bestTrade = { pnl: -999, symbol: '' };
        let worstTrade = { pnl: 999, symbol: '' };

        history.forEach(t => {
            const pnl = t.final_pnl || t.pnl || 0;
            totalPnl += pnl;
            if (pnl > 0) winners++;
            if (pnl < 0) losers++;
            if (pnl > bestTrade.pnl) bestTrade = { pnl, symbol: t.symbol, type: t.type };
            if (pnl < worstTrade.pnl) worstTrade = { pnl, symbol: t.symbol, type: t.type };
        });

        console.log(JSON.stringify({
            analytics,
            summary: {
                totalActive: active.length,
                totalHistorical: history.length,
                historicalTotalPnl: totalPnl,
                winRate: totalTrades > 0 ? (winners / totalTrades) * 100 : 0,
                winners,
                losers,
                bestTrade,
                worstTrade
            },
            status
        }, null, 2));

    } catch (e) {
        console.error("Error fetching local API data:", e.message);
    }
}
analyze();
